import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AUTOMATIC_LIMIT, suiteNames, TIERS } from "./budget-plan.js";
import { startRequestBudget } from "./request-budget.js";

const tier = TIERS.find((name) => name === process.argv[2]);
if (!tier) throw new Error("Expected the skills, agents, or workflow tier");
const filters = tier === "workflow" ? ["workflow/"] : suiteNames(process.env.EVAL_SUITES).map((name) => `${tier}/${name}/`);
if (!filters.length) throw new Error(`No eval suites selected for ${tier}`);

const limit = Number(process.env.EVAL_CALL_LIMIT);
const needsApproval = limit > AUTOMATIC_LIMIT || process.env.EVAL_APPROVAL_REQUIRED === "true";
if (needsApproval && process.env.EVAL_BUDGET_APPROVAL !== "enabled") {
  throw new Error("OpenRouter approval environment is not configured");
}

const budget = await startRequestBudget(limit, process.env.OPENROUTER_API_KEY ?? "");
try {
  const vitest = fileURLToPath(new URL("../../node_modules/vitest/vitest.mjs", import.meta.url));
  const child = spawn(process.execPath, [vitest, "run", "--no-file-parallelism", ...filters], {
    stdio: "inherit",
    env: {
      ...process.env,
      EVAL_BACKEND: "openrouter",
      OPENROUTER_API_KEY: budget.token,
      OPENROUTER_BASE_URL: `${budget.url}/api/v1`,
      EVAL_ANTHROPIC_BASE_URL: `${budget.url}/api`,
    },
  });
  const [exitCode] = await once(child, "exit");
  const { used, denied } = budget.totals();
  const summary = `${tier} sent ${used} of ${limit} planned OpenRouter requests. Declined after reaching the limit: ${denied}.`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
  process.exitCode = exitCode === 0 && denied === 0 ? 0 : 1;
} finally {
  await budget.close();
}
