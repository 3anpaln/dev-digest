import { appendFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MAX_TURNS } from "../config.js";
import type { AgentCase, SkillCase, WorkflowCase } from "../dsl/case.js";

export const AUTOMATIC_LIMIT = 10;
export const TIERS = ["skills", "agents", "workflow"] as const;
type Tier = typeof TIERS[number];
type Limits = Record<Tier, number>;

export function allocateBudget(limits: Limits, allowAutomatic: boolean) {
  let remaining = allowAutomatic ? AUTOMATIC_LIMIT : 0;
  return TIERS.map((tier) => {
    const limit = limits[tier];
    const requiresApproval = limit > remaining;
    if (!requiresApproval) remaining -= limit;
    return { tier, limit, requiresApproval };
  });
}

export function suiteNames(value: string | undefined): string[] {
  const names: unknown = JSON.parse(value ?? "[]");
  if (!Array.isArray(names) || names.some((name) =>
    typeof name !== "string" || !name || /[/\\\r\n]/.test(name) || name === "." || name === "..")) {
    throw new Error("Expected a JSON array of eval suite names");
  }
  return [...new Set<string>(names)];
}

async function loadCases<Case>(dir: string): Promise<Case[]> {
  const evalFiles = readdirSync(dir).filter((file) => file.endsWith(".eval.ts"));
  if (!evalFiles.length) throw new Error(`No eval files in ${dir}`);
  const suites = await Promise.all(evalFiles.map(async (file): Promise<Case[]> => {
    const casesPath = resolve(dir, file.replace(/\.eval\.ts$/, ".cases.ts"));
    const { cases } = await import(pathToFileURL(casesPath).href);
    if (!Array.isArray(cases) || !cases.length) throw new Error(`No exported cases in ${casesPath}`);
    return cases;
  }));
  return suites.flat();
}

function judgeCalls(c: SkillCase) {
  return c.practices?.length ? 1 : 0;
}

function toolCalls(maxTurns = MAX_TURNS) {
  // Set aside requests for the SDK and nested agents in addition to the configured turns.
  return Math.max(AUTOMATIC_LIMIT + 1, maxTurns + Math.ceil(maxTurns / 4));
}

async function writePlan() {
  const skills = suiteNames(process.env.CHANGED_SKILLS);
  const agents = suiteNames(process.env.CHANGED_AGENTS);
  const [skillCases, agentCases, workflowCases] = await Promise.all([
    Promise.all(skills.map((name) => loadCases<SkillCase>(`skills/${name}`))),
    Promise.all(agents.map((name) => loadCases<AgentCase>(`agents/${name}`))),
    process.env.RUN_WORKFLOW === "true" ? loadCases<WorkflowCase>("workflow") : [],
  ]);
  const limits = {
    skills: skillCases.flat().reduce((n, c) => n + 1 + judgeCalls(c), 0),
    agents: agentCases.flat().reduce((n, c) => n + (c.responseOnly ? 1 : toolCalls(c.maxTurns)) + judgeCalls(c), 0),
    workflow: workflowCases.reduce((n, c) => n + (c.kind === "contrast" ? 2 : 1) * toolCalls(c.maxTurns), 0),
  };
  if (Object.values(limits).some((limit) => !Number.isSafeInteger(limit) || limit < 0)) {
    throw new Error("Invalid OpenRouter request plan");
  }
  const suites = { skills, agents, workflow: workflowCases.map((c) => c.name) };
  const plan = allocateBudget(limits, process.env.GITHUB_EVENT_NAME === "pull_request" && process.env.GITHUB_RUN_ATTEMPT === "1");
  const automatic = plan.reduce((n, job) => n + (job.requiresApproval ? 0 : job.limit), 0);
  const awaitingApproval = plan.reduce((n, job) => n + (job.requiresApproval ? job.limit : 0), 0);
  const summary = [
    "## OpenRouter request plan",
    "",
    `Up to ${AUTOMATIC_LIMIT} automatic requests per PR update. Manual runs and reruns require approval.`,
    "",
    `**This plan** allocates ${automatic} automatic requests and ${awaitingApproval} requests requiring approval.`,
    "",
    "| Job | Selected evals | Request limit | Starts |",
    "| --- | --- | ---: | --- |",
  ];
  const outputs: string[] = [];
  for (const { tier, limit, requiresApproval } of plan) {
    outputs.push(`${tier}_limit=${limit}`, `${tier}_approval=${requiresApproval}`);
    const names = suites[tier].join(", ").replaceAll("|", "\\|").replace(/[\r\n]/g, " ");
    const start = requiresApproval ? `Approve \`evals-${tier}-approved\`` : "Automatically";
    summary.push(`| ${tier} | ${names || "None"} | ${limit} | ${limit ? start : "Skipped"} |`);
  }
  console.log(summary.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n");
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputs.join("\n") + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await writePlan();
