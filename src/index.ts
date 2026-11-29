#!/usr/bin/env node
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig, loadHttpConfig } from "./config.js";
import { safeError } from "./http.js";
import { startHttpServer } from "./mcp-http.js";
import { connectMcpServer, maxMessageBytes } from "./server.js";

const usage = "Usage: jira-mcp [--http]\n  Default: MCP over stdio\n  --http: authenticated Streamable HTTP on 127.0.0.1\n";

async function main() {
  let options;
  try {
    options = parseArgs({ options: { http: { type: "boolean" }, help: { type: "boolean", short: "h" } } }).values;
  } catch {
    process.stderr.write(usage);
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    process.stdout.write(usage);
    return;
  }
  const config = loadConfig(process.env);
  if (options.http) {
    const listener = await startHttpServer(config, loadHttpConfig(process.env));
    const stop = () => { listener.close(); listener.closeAllConnections(); };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    return;
  }
  await connectMcpServer(config, new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: maxMessageBytes }));
}

main().catch((error: unknown) => {
  process.stderr.write(`[jira-mcp] Could not start: ${safeError(error).error}\n`);
  process.exitCode = 1;
});
