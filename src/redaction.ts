import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function makeRedactor(values: (string | undefined)[]) {
  const variants = new Set(values.flatMap((value) => {
    if (!value) return [];
    return [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value),
      new URLSearchParams({ value }).toString().slice("value=".length)];
  }));
  const patterns = [
    "\\b(?:Basic|Bearer|JWT)\\s+[A-Za-z0-9._~+/=-]+",
    "\\beyJ[\\w-]+\\.[\\w-]+\\.[\\w-]+\\b",
    ...[...variants].sort((a, b) => b.length - a.length).map(escapeRegex),
  ];
  const pattern = new RegExp(patterns.join("|"), "gi");
  return (text: string) => text.replace(pattern, "[REDACTED]");
}

export function protectToolResults(transport: Transport, redact: (text: string) => string) {
  function redactJson(value: unknown): unknown {
    if (typeof value === "string") return redact(value);
    if (Array.isArray(value)) return value.map(redactJson);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [redact(key), redactJson(child)]));
    }
    return value;
  }

  function redactText(text: string): string {
    if (text.startsWith("{")) {
      try {
        return JSON.stringify(redactJson(JSON.parse(text)), null, 2);
      } catch {
        return "Response could not be safely returned";
      }
    }
    return redact(text);
  }

  const send = transport.send.bind(transport);
  transport.send = (message, options) => {
    // Include validation errors generated before a tool handler is called.
    if ("error" in message) {
      return send({ ...message, error: { code: message.error.code, message: redact(message.error.message) } }, options);
    }
    if ("result" in message && Array.isArray(message.result.content)) {
      const content = message.result.content.map((block: { type?: string; text?: string }) =>
        block.type === "text" && typeof block.text === "string" ? { ...block, text: redactText(block.text) } : block);
      return send({ ...message, result: { ...message.result, content } }, options);
    }
    return send(message, options);
  };
}
