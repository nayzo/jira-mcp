import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import type { Config, loadHttpConfig } from "./config.js";
import { OperationError } from "./http.js";
import { connectMcpServer, maxMessageBytes } from "./server.js";

const address = "127.0.0.1";

function reject(response: ServerResponse, status: number, message: string, code = -32000) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message } }));
}

export async function startHttpServer(config: Config, { port, token }: ReturnType<typeof loadHttpConfig>) {
  const expected = Buffer.from(`Bearer ${token}`);
  let authority: string;

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (request.headers.host !== authority ||
      (request.headers.origin !== undefined && request.headers.origin !== `http://${authority}`)) {
      return reject(response, 403, "Host or Origin is not allowed");
    }
    if (request.url !== "/mcp") return reject(response, 404, "Use /mcp");
    const auth = Buffer.from(request.headers.authorization ?? "");
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      response.setHeader("WWW-Authenticate", "Bearer");
      return reject(response, 401, "A valid MCP bearer token is required");
    }
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      return reject(response, 405, "This stateless endpoint accepts POST only");
    }
    const version = request.headers["mcp-protocol-version"];
    if (version !== undefined && (typeof version !== "string" || !SUPPORTED_PROTOCOL_VERSIONS.includes(version))) {
      return reject(response, 400, "Unsupported MCP protocol version");
    }
    response.setHeader("Cache-Control", "no-store");

    const chunks: Buffer[] = [];
    let bytes = 0;
    // Keep the socket open long enough to return a 413 when a chunked body exceeds the limit.
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      const part = Buffer.from(chunk as Uint8Array);
      bytes += part.length;
      if (bytes > maxMessageBytes) {
        response.setHeader("Connection", "close");
        return reject(response, 413, "MCP message exceeds the size limit");
      }
      chunks.push(part);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return reject(response, 400, "Invalid JSON", -32700);
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = await connectMcpServer(config, transport, token);
    response.once("close", () => { void server.close().catch(() => undefined); });
    await transport.handleRequest(request, response, body);
  }

  const listener = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) reject(response, 500, "Could not process the MCP request");
      else response.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    listener.once("error", () => reject(new OperationError("Could not listen on the configured loopback port")));
    listener.listen(port, address, () => {
      authority = new URL(`http://${address}:${(listener.address() as AddressInfo).port}`).host;
      resolve();
    });
  });
  return listener;
}
