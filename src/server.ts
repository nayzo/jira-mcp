import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { Config } from "./config.js";
import { JiraClient } from "./jira/api.js";
import { registerTools } from "./jira/tools.js";
import { makeRedactor, protectToolResults } from "./redaction.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
export const maxMessageBytes = 1024 * 1024;

export async function connectMcpServer(config: Config, transport: Transport, httpToken?: string) {
  const { jira, zephyr } = config;
  const redact = makeRedactor([
    jira.username, jira.token, Buffer.from(`${jira.username}:${jira.token}`).toString("base64"),
    zephyr?.accessKey, zephyr?.secretKey, zephyr?.accountId, httpToken,
  ]);
  const server = new McpServer({ name: "jira-mcp", version }, { maxToolInputElements: 1000 });
  registerTools(server, new JiraClient(jira), config, redact);
  protectToolResults(transport, redact);
  await server.connect(transport);
  return server;
}
