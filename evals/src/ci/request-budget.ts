import { randomBytes } from "node:crypto";
import { createServer, request, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from "node:http";
import { request as requestHttps } from "node:https";
import { once } from "node:events";

const ENDPOINTS = new Set(["/api/v1/chat/completions", "/api/v1/messages", "/api/v1/messages/count_tokens"]);

function reject(req: IncomingMessage, res: ServerResponse, status: number, message: string) {
  req.resume();
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ type: "error", error: { type: "permission_error", message } }));
}

export async function startRequestBudget(limit: number, apiKey: string, upstream = new URL("https://openrouter.ai")) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("OpenRouter request limit must be a positive integer");
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not available");
  const token = randomBytes(24).toString("hex");
  let used = 0;
  let denied = 0;
  const send = upstream.protocol === "https:" ? requestHttps : request;
  const server = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${token}` && req.headers["x-api-key"] !== token) {
      reject(req, res, 401, "Invalid eval runtime credential");
      return;
    }
    const { pathname, search } = new URL(req.url ?? "/", "http://localhost");
    if (req.method !== "POST" || !ENDPOINTS.has(pathname)) {
      reject(req, res, 404, "Unsupported OpenRouter endpoint");
      return;
    }
    if (used >= limit) {
      denied++;
      reject(req, res, 403, `OpenRouter request limit reached (${limit})`);
      return;
    }

    // Reserve before opening the upstream connection, including failed requests and retries.
    used++;
    const headers: OutgoingHttpHeaders = { ...req.headers, authorization: `Bearer ${apiKey}` };
    delete headers.host;
    delete headers.connection;
    delete headers["x-api-key"];
    const forward = send(new URL(pathname + search, upstream), { method: "POST", headers, timeout: 240_000 }, (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.on("error", () => res.destroy());
      response.pipe(res);
    });
    forward.on("timeout", () => forward.destroy(new Error("OpenRouter timed out")));
    forward.on("error", () => {
      if (res.headersSent) res.destroy();
      else reject(req, res, 502, "OpenRouter connection failed");
    });
    req.on("error", () => forward.destroy());
    res.on("close", () => forward.destroy());
    req.pipe(forward);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("OpenRouter budget server has no TCP address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    token,
    totals: () => ({ used, denied }),
    close: () => new Promise<void>((resolve, rejectClose) => {
      server.close((error) => error ? rejectClose(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
