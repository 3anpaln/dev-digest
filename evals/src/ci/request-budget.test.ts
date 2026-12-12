import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test } from "vitest";
import { allocateBudget } from "./budget-plan.js";
import { startRequestBudget } from "./request-budget.js";

test("allocates a shared ten-request automatic allowance across jobs", () => {
  expect(allocateBudget({ skills: 8, agents: 2, workflow: 113 }, true)).toEqual([
    { tier: "skills", limit: 8, requiresApproval: false },
    { tier: "agents", limit: 2, requiresApproval: false },
    { tier: "workflow", limit: 113, requiresApproval: true },
  ]);
  expect(allocateBudget({ skills: 8, agents: 3, workflow: 0 }, true)[1].requiresApproval).toBe(true);
  expect(allocateBudget({ skills: 0, agents: 2, workflow: 0 }, false)[1].requiresApproval).toBe(true);
});

test("counts calls to either endpoint before forwarding and denies concurrent overages", async () => {
  const requests: { path?: string; auth?: string }[] = [];
  const upstream = createServer((req, res) => {
    requests.push({ path: req.url, auth: req.headers.authorization });
    req.resume();
    if (req.url === "/api/v1/messages") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end("data: message\n\n");
    } else {
      res.writeHead(500);
      res.end("retryable failure");
    }
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP test server");
  const budget = await startRequestBudget(2, "upstream-credential", new URL(`http://127.0.0.1:${address.port}`));
  const post = (path: string, headers: Record<string, string>) =>
    fetch(budget.url + path, { method: "POST", headers, body: "{}" });
  try {
    const unauthorized = await post("/api/v1/messages", {});
    expect(unauthorized.status).toBe(401);
    await unauthorized.text();

    const first = await post("/api/v1/chat/completions", { authorization: `Bearer ${budget.token}` });
    expect(first.status).toBe(500);
    await first.text();

    const results = await Promise.all(Array.from({ length: 4 }, () =>
      post("/api/v1/messages", { "x-api-key": budget.token }),
    ));
    expect(results.map((response) => response.status).sort()).toEqual([200, 403, 403, 403]);
    expect(await Promise.all(results.map((response) => response.text()))).toContain("data: message\n\n");
    expect(budget.totals()).toEqual({ used: 2, denied: 3 });
    expect(requests).toEqual([
      { path: "/api/v1/chat/completions", auth: "Bearer upstream-credential" },
      { path: "/api/v1/messages", auth: "Bearer upstream-credential" },
    ]);
  } finally {
    await budget.close();
    upstream.close();
    upstream.closeAllConnections();
  }
});
