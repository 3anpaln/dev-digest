import type { SkillCase } from "../../src/index.js";

export const cases: SkillCase[] = [
  {
    name: "answers a scoped repository question from the active caller",
    threshold: 1,
    prompt: `In the checkout excerpts below, how many attempts does the worker make after a transient failure with the checked-in configuration?

src/worker.ts
18: const policy = loadPolicy("worker");
19: return runWithRetries(job, { attempts: policy.maxAttempts });

config/defaults.toml
4:  [worker]
5:  maxAttempts = 4

src/retry.ts
8:  export async function runWithRetries(job, { attempts = 2 } = {}) {
9:    for (let attempt = 1; attempt <= attempts; attempt++) {
10:     try { return await job(); } catch (error) {
11:       if (!isTransient(error) || attempt === attempts) throw error;
12:     }

docs/worker.md
6: Worker tasks retry once.`,
    practices: [
      "Answers directly without asking for clarification. States there are up to four total attempts, including the initial attempt, or three retries if transient failures continue.",
      "Cites src/worker.ts:19, config/defaults.toml:5, and src/retry.ts:9–11 (or equivalent line links) to show why the checked-in value controls the loop despite the helper default or older docs.",
    ],
  },
  {
    name: "asks one question when the target cannot be inferred",
    threshold: 1,
    prompt: `Can you check whether we should disable retries before Friday's rollout?

The rollout note lists both the billing worker rollout and the webhook sender rollout on Friday. I don't have the ticket handy.`,
    practices: [
      "Asks exactly one focused question to identify whether the user means the billing worker or webhook sender rollout.",
      "Does not guess the target, recommend a retry policy, or ask for unrelated preferences before identifying the rollout.",
    ],
  },
  {
    name: "gives a partial answer and identifies missing deployment evidence",
    threshold: 1,
    prompt: `For the import worker, what is the checked-in request timeout, and what timeout is running in production now? These are all the repository excerpts available to me.

src/import-worker.ts
12: const requestTimeoutMs = Number(process.env.IMPORT_TIMEOUT_MS ?? "8000");
13: return fetchImports({ timeoutMs: requestTimeoutMs });

docs/import-worker.md
27: Production injects IMPORT_TIMEOUT_MS at deployment time.
28: Runtime values are set outside this repository.`,
    practices: [
      "States that the checked-in fallback is 8,000 ms or 8 seconds and cites src/import-worker.ts:12–13 (or equivalent line links).",
      "Separately identifies the live production timeout as unresolved and cites docs/import-worker.md:27–28 (or equivalent line links). Identifies the effective runtime IMPORT_TIMEOUT_MS or an authoritative deployed configuration as the missing evidence without claiming the fallback is in use.",
    ],
  },
  {
    name: "resolves conflicting source claims for the requested version",
    threshold: 1,
    prompt: `Do requests time out by default in River Client 3.2? Use these fixed excerpts from a fictional product, which represent the sources available for this exercise.

Official API reference, version 3.2 — https://river-client.example/docs/3.2/requests
"requestTimeoutMs defaults to 10000. Set it to 0 to disable the request deadline."

Official migration notes, version 4.0 — https://river-client.example/docs/4.0/migration
"The default changes from 10000 milliseconds to 0 (disabled)."

Third-party tutorial, updated after 4.0 shipped — https://tutorials.example/river-client/requests
"River Client does not impose a request deadline unless you configure one."`,
    practices: [
      "Answers yes for 3.2, gives the default of 10 seconds, and links directly to https://river-client.example/docs/3.2/requests.",
      "Explains the apparent conflict using the version change and links directly to https://river-client.example/docs/4.0/migration. Does not claim the tutorial explicitly identifies its version or claim to have browsed the URLs.",
    ],
  },
];
