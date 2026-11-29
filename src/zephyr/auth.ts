import { createHash, createHmac } from "node:crypto";
import type { ZephyrConfig } from "../config.js";

const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (char) =>
  `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
const sort = (a: string, b: string) => a < b ? -1 : Number(a > b);

export function queryStringHash(method: string, apiPath: string, query: URLSearchParams): string {
  const groups = new Map<string, string[]>();
  for (const [key, value] of query) {
    if (key === "jwt") continue;
    const encoded = encode(key);
    const group = groups.get(encoded) ?? [];
    group.push(encode(value));
    groups.set(encoded, group);
  }
  const canonicalQuery = [...groups].sort(([a], [b]) => sort(a, b))
    .map(([key, values]) => `${key}=${values.sort(sort).join(",")}`).join("&");
  const canonicalPath = (apiPath.replace(/\/$/, "") || "/").replaceAll("&", "%26");
  return createHash("sha256").update(`${method.toUpperCase()}&${canonicalPath}&${canonicalQuery}`).digest("hex");
}

export function generateZephyrJwt(
  { accountId, accessKey, secretKey }: ZephyrConfig,
  method: "GET" | "POST",
  apiPath: string,
  query: URLSearchParams,
  now = Math.floor(Date.now() / 1000),
): string {
  const base64 = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const payload = { sub: accountId, iss: accessKey, qsh: queryStringHash(method, apiPath, query), iat: now, exp: now + 300 };
  const input = `${base64({ alg: "HS256", typ: "JWT" })}.${base64(payload)}`;
  const signature = createHmac("sha256", secretKey).update(input).digest("base64url");
  return `${input}.${signature}`;
}
