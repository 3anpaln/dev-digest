import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parse as parseYaml, stringify } from 'yaml';
import { createHash } from 'node:crypto';
import { AgentManifest } from '@devdigest/shared';

export type ExportConfig = {
  repo: string;
  base: string;
  agent: { id: string; name: string; model: string; systemPrompt: string; strategy: string; ciFailOn: string };
  skills: Array<{ name: string; body: string }>;
  triggers: string[];
  postAs: 'github_review' | 'pr_comment' | 'none';
};

const checkoutScript = [
  'git init .',
  'git remote add origin "https://github.com/$GITHUB_REPOSITORY.git"',
  'GIT_AUTH="$(printf \'x-access-token:%s\' "$GITHUB_TOKEN" | base64 -w0)"',
  'printf \'::add-mask::%s\\n\' "$GIT_AUTH"',
  'GIT_AUTH_HEADER="AUTHORIZATION: basic $GIT_AUTH" GIT_TERMINAL_PROMPT=0 git --config-env=http.https://github.com/.extraheader=GIT_AUTH_HEADER fetch --no-tags --depth=1 origin "$BASE_SHA"',
  'git checkout --detach FETCH_HEAD',
].join('\n');

const reviewCondition = (base: string, legacy = false) =>
  "github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.base.ref == '" + base + "'" +
  (legacy ? '' : " && github.event.pull_request.head.ref != 'devdigest/ci'");

const workflow = (config: ExportConfig, runnerDigest: string, runnerPaths: string[]) => {
  const runnerPathArgs = runnerPaths.join(' ');
  return `name: DevDigest Review
on:
  pull_request:
    types: [${config.triggers.join(', ')}]
    branches: [${config.base}]
permissions:
  contents: read
  pull-requests: write
jobs:
  review:
    if: ${reviewCondition(config.base)}
    runs-on: ubuntu-latest
    steps:
      - name: Check out trusted base revision
        run: |
          ${checkoutScript.replaceAll('\n', '\n          ')}
        env:
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          BASE_SHA: \${{ github.event.pull_request.base.sha }}
      - name: Verify bundled runner
        run: |
          ACTUAL_RUNNER_SHA256="$(sha256sum ${runnerPathArgs} | sha256sum | cut -d' ' -f1)"
          test "$ACTUAL_RUNNER_SHA256" = "$EXPECTED_RUNNER_SHA256"
        env:
          EXPECTED_RUNNER_SHA256: '${runnerDigest}'
      - name: Run bundled DevDigest agent
        run: node .devdigest/runner/index.js
        env:
          GITHUB_REPOSITORY: \${{ github.repository }}
          PR_NUMBER: \${{ github.event.pull_request.number }}
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
          OPENROUTER_API_KEY: \${{ secrets.OPENROUTER_API_KEY }}
          DEVDIGEST_POST_AS: ${config.postAs}
`;
};

function resolveRunnerRoot() {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const builtRunner = path.join(moduleDir, 'runner');
  return existsSync(builtRunner)
    ? builtRunner
    : path.resolve(moduleDir, '../../../../agent-runner/dist');
}

/** One canonical list is used by Preview, PR publishing, and ZIP response. */
export async function buildCiFiles(config: ExportConfig, runnerRoot = resolveRunnerRoot()) {
  const slug = config.agent.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'review-agent';
  const runnerNames = (await readdir(runnerRoot)).filter((name) => name.endsWith('.js') || name === 'package.json').sort();
  const runnerFiles = await Promise.all(runnerNames.map(async (name) => ({
    path: `.devdigest/runner/${name}`, contents: await readFile(path.join(runnerRoot, name), 'utf8'), editable: false,
  })));
  const runnerDigestInput = runnerFiles.slice().sort((a, b) => a.path.localeCompare(b.path, 'en'))
    .map((file) => `${createHash('sha256').update(file.contents).digest('hex')}  ${file.path}\n`).join('');
  const runnerDigest = createHash('sha256').update(runnerDigestInput).digest('hex');
  const files = [
    { path: `.devdigest/agents/${slug}.yaml`, contents: stringify(AgentManifest.parse({
      agent_id: config.agent.id, name: config.agent.name, provider: 'openrouter', model: config.agent.model,
      system_prompt: config.agent.systemPrompt, skills: config.skills.map((s) => s.name),
      strategy: config.agent.strategy, ci_fail_on: config.agent.ciFailOn,
    })), editable: false },
    ...config.skills.map((skill) => ({
      path: `.devdigest/skills/${skill.name}.md`, contents: skill.body, editable: false,
    })),
    { path: '.devdigest/memory.jsonl', contents: '', editable: false },
    ...runnerFiles,
    { path: '.github/workflows/devdigest-review.yml', contents: workflow(config, runnerDigest, runnerFiles.map((file) => file.path).sort()), editable: true },
  ];
  return files;
}

/** Guard workflow edits against removing the trusted execution path. */
export function validateWorkflow(value: string, base: string, triggers: string[], options: {
  legacyProvider?: Exclude<AgentManifest['provider'], 'openrouter'>;
  generatedWorkflow?: string;
} = {}): string | null {
  let doc: Record<string, any>;
  try { doc = parseYaml(value) as Record<string, any>; } catch { return 'Workflow YAML is invalid.'; }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return 'Workflow YAML must contain a mapping.';
  if (Object.keys(doc).some((key) => !['name', 'on', 'permissions', 'jobs'].includes(key))) return 'Remove workflow extensions that can change the trusted execution path.';
  const event = options.legacyProvider ? 'pull_request_target' : 'pull_request';
  const trigger = doc.on?.[event];
  if (Object.keys(doc.on ?? {}).length !== 1 || Object.keys(trigger ?? {}).some((key) => !['types', 'branches'].includes(key))) return 'Keep the workflow limited to ' + event + '.';
  if (!trigger) return 'Use the ' + event + ' event.';
  if (!Array.isArray(trigger.types) || triggers.some((event) => !trigger.types.includes(event)) || trigger.types.some((event: string) => !['opened', 'synchronize', 'reopened'].includes(event))) return 'Keep only the selected pull request event types enabled.';
  if (!Array.isArray(trigger.branches) || !trigger.branches.includes(base)) return 'Keep the workflow scoped to the repository default branch.';
  if (doc.permissions?.contents !== 'read' || doc.permissions?.['pull-requests'] !== 'write' || Object.keys(doc.permissions ?? {}).length !== 2) return 'Keep contents: read and pull-requests: write permissions.';
  const job = doc.jobs?.review;
  if (!job || Object.keys(doc.jobs).length !== 1 || job['runs-on'] !== 'ubuntu-latest' || Object.keys(job).some((key) => !['if', 'runs-on', 'steps'].includes(key))) return 'Keep only the DevDigest review job on ubuntu-latest.';
  if (job.if !== reviewCondition(base, Boolean(options.legacyProvider))) {
    return 'Keep the review job scoped to eligible same-repository pull requests.';
  }
  const steps = job.steps;
  if (!Array.isArray(steps) || steps.length !== 3 || steps.some((step: unknown) => typeof step !== 'object' || step === null || Array.isArray(step))) return 'Keep exactly the trusted checkout, runner verification, and bundled runner steps.';
  const checkout = steps[0];
  if (Object.keys(checkout).some((key) => !['name', 'run', 'env'].includes(key)) ||
    Object.keys(steps[1]).some((key) => !['name', 'run', 'env'].includes(key)) ||
    Object.keys(steps[2]).some((key) => !['name', 'run', 'env'].includes(key))) return 'Remove additional step controls from the trusted workflow.';
  if (String(checkout.run).trim() !== checkoutScript || Object.keys(checkout.env ?? {}).length !== 2 || checkout.env?.BASE_SHA !== '${{ github.event.pull_request.base.sha }}' || checkout.env?.GITHUB_TOKEN !== '${{ secrets.GITHUB_TOKEN }}') return 'Check out the trusted pull request base SHA before running the agent.';
  const verifyRunner = steps[1];
  const verifyScript = String(verifyRunner.run ?? '').trim();
  if (verifyRunner.name !== 'Verify bundled runner' || !/^ACTUAL_RUNNER_SHA256="\$\(sha256sum (?:\.devdigest\/runner\/[A-Za-z0-9._-]+ ?)+\| sha256sum \| cut -d' ' -f1\)"\ntest "\$ACTUAL_RUNNER_SHA256" = "\$EXPECTED_RUNNER_SHA256"$/.test(verifyScript) ||
    !/^[a-f0-9]{64}$/.test(String(verifyRunner.env?.EXPECTED_RUNNER_SHA256 ?? '')) || Object.keys(verifyRunner.env ?? {}).length !== 1) {
    return 'Verify the bundled runner files against the workflow checksum before execution.';
  }
  const runnerStep = steps[2];
  if (options.generatedWorkflow) {
    const [, expectedVerification, expectedRunner] = parseYaml(options.generatedWorkflow).jobs.review.steps;
    if (verifyScript !== expectedVerification.run.trim() ||
      verifyRunner.env.EXPECTED_RUNNER_SHA256 !== expectedVerification.env.EXPECTED_RUNNER_SHA256) {
      return 'Regenerate the workflow so it verifies the runner files in this export.';
    }
    if (runnerStep.env?.DEVDIGEST_POST_AS !== expectedRunner.env.DEVDIGEST_POST_AS ||
      trigger.types.length !== triggers.length) return 'Match the trigger and reporting settings selected in Configure.';
  }
  const providerKey = options.legacyProvider === 'openai' ? 'OPENAI_API_KEY'
    : options.legacyProvider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENROUTER_API_KEY';
  if (!runnerStep.env || Object.keys(runnerStep.env).length !== 5) return 'Keep only the runner environment required for this agent.';
  if (runnerStep.run !== 'node .devdigest/runner/index.js' || runnerStep.env?.[providerKey] !== `\${{ secrets.${providerKey} }}` ||
    runnerStep.env?.GITHUB_TOKEN !== '${{ secrets.GITHUB_TOKEN }}' || runnerStep.env?.GITHUB_REPOSITORY !== '${{ github.repository }}' ||
    runnerStep.env?.PR_NUMBER !== '${{ github.event.pull_request.number }}' ||
    !['github_review', 'pr_comment', 'none'].includes(runnerStep.env?.DEVDIGEST_POST_AS)) return 'Run the bundled runner directly with only the configured repository, PR, and model secrets.';
  return null;
}
