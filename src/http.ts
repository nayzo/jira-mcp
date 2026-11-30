type Method = "GET" | "POST" | "PUT" | "DELETE";
type WriteFailure = "rejected" | "uncertain";

export class OperationError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly operation?: string,
    readonly writeFailure?: WriteFailure,
  ) {
    super(message);
  }
}

export function safeError(error: unknown): { error: string; status?: number; operation?: string } {
  if (!(error instanceof OperationError)) return { error: "Unexpected internal error" };
  return {
    error: error.message,
    status: error.status,
    operation: error.operation,
  };
}

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

// Bounds the memory used by one upstream response and the size of what can reach the MCP client.
async function readLimitedJson(response: Response): Promise<{ data?: unknown; failure?: string }> {
  const tooLarge = { failure: "response exceeds the 5 MB limit" };
  if (Number(response.headers.get("Content-Length")) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    return tooLarge;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    // Leaving the loop early cancels the response body.
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_RESPONSE_BYTES) return tooLarge;
      chunks.push(chunk);
    }
  } catch {
    return { failure: "response was interrupted" };
  }
  try {
    return { data: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch {
    return { failure: "invalid JSON from server" };
  }
}

function retryDelay(header: string | null): number {
  if (header === null) return 2_000;
  if (/^\d+$/.test(header)) return Number(header) * 1_000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 2_000;
}

export async function requestJson<T>(
  url: string,
  operation: string,
  method: Method,
  headers: Record<string, string>,
  body?: unknown,
  expectJson = true,
): Promise<T> {
  const isWrite = method !== "GET";
  const encodedBody = body === undefined ? undefined : JSON.stringify(body);
  const send = () => fetch(url, {
    method,
    headers: { Accept: "application/json", ...(body !== undefined && { "Content-Type": "application/json" }), ...headers },
    body: encodedBody,
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  let response: Response;
  try {
    response = await send();
    const delay = retryDelay(response.headers.get("Retry-After"));
    if (method === "GET" && response.status === 429 && delay <= 10_000) {
      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, delay));
      response = await send();
    }
  } catch {
    throw new OperationError(
      `${operation}: request failed${isWrite ? "; verify whether the write succeeded before retrying" : ""}`,
      undefined, operation, isWrite ? "uncertain" : undefined,
    );
  }

  if (response.ok && !expectJson) {
    await response.body?.cancel().catch(() => undefined);
    return undefined as T;
  }
  if (response.ok) {
    const { data, failure } = await readLimitedJson(response);
    if (failure === undefined) return data as T;
    throw new OperationError(
      `${operation}: ${failure}${isWrite ? "; verify whether the write succeeded before retrying" : ""}`,
      response.status, operation, isWrite ? "uncertain" : undefined,
    );
  }

  await response.body?.cancel().catch(() => undefined);
  const refused = response.status >= 400 && response.status < 500 && response.status !== 408;
  const hint = ({
    400: "check the fields and their values in Jira or Zephyr",
    401: "check your configured credentials",
    403: "check permissions for this operation",
    404: "check the identifier and access permissions",
    429: "rate limited; try again later",
  } as Record<number, string>)[response.status];
  const detail = isWrite && !refused ? "verify whether the write succeeded before retrying" : hint;
  throw new OperationError(`${operation}: HTTP ${response.status}${detail ? `; ${detail}` : ""}`, response.status, operation,
    isWrite ? (refused ? "rejected" : "uncertain") : undefined);
}
