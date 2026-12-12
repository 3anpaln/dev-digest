import { spawnSync } from 'node:child_process';
import { constants, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const evalDir = fileURLToPath(new URL('.', import.meta.url));
const rootDir = fileURLToPath(new URL('../../../../', import.meta.url));
const workspace = fileURLToPath(new URL('../../unit-testing-workspace/', import.meta.url));
const vitest = join(rootDir, 'reviewer-core', 'node_modules', 'vitest', 'vitest.mjs');

const cases = {
  'unique-labels': [
    ['skip-trimming', 'const trimmed = label.trim();', 'const trimmed = label;'],
    ['keep-blanks', "key === '' || seen.has(key)", 'seen.has(key)'],
    ['case-sensitive-dedupe', 'const key = trimmed.toLowerCase();', 'const key = trimmed;'],
    ['sort-output', 'return result;', 'return result.sort();'],
    ['mutate-input', 'return result;', '(labels as string[]).sort();\n  return result;'],
  ],
  'cache-expiry-clock': [
    ['inclusive-expiry', 'now < expiresAt)', 'now <= expiresAt)'],
    ['inclusive-grace-end', 'now < expiresAt + staleFor)', 'now <= expiresAt + staleFor)'],
    ['ignore-grace', 'now < expiresAt + staleFor)', 'now < expiresAt)'],
  ],
  'debouncer-timers': [
    ['retain-first-enqueue', '    cancel();\n    timer =', '    if (timer !== undefined) return;\n    timer ='],
    ['retain-old-callbacks', '    cancel();\n    timer =', '    timer ='],
    ['ignore-cancel', '    clearTimeout(timer);', '    void timer;'],
    [
      'disable-reuse-after-cancel',
      'return { cancel, enqueue };',
      'return { cancel: () => { cancel(); enqueue = () => {}; }, enqueue: (value: T) => enqueue(value) };',
    ],
  ],
  'stale-review': [
    ['exclusive-cutoff', 'ageMs >=', 'ageMs >'],
    ['early-cutoff', 'ageMs >= STALE_AFTER_DAYS * 24 * 60 * 60 * 1000', 'ageMs >= STALE_AFTER_DAYS * 24 * 60 * 60 * 1000 - 1'],
    ['merged-can-be-stale', 'review.status !== "open"', 'review.status === "dismissed"'],
    ['dismissed-can-be-stale', 'review.status !== "open"', 'review.status === "merged"'],
  ],
};

function fixturePath(name) {
  const file = name === 'stale-review' ? 'stale-review.ts' : 'fixtures.ts';
  return join(evalDir, name, 'files', file);
}

function runSuites(scratch, suites, fixtureName, fixture) {
  const resultFile = join(scratch, 'result.json');
  writeFileSync(join(scratch, fixtureName), fixture);
  rmSync(resultFile, { force: true });
  const execution = spawnSync(process.execPath, [
    vitest, 'run', '--globals', '--maxWorkers=1', '--minWorkers=1', '--no-cache',
    '--reporter=json', `--outputFile=${resultFile}`,
    ...suites.map((suite) => join(scratch, suite)),
  ], { cwd: rootDir, encoding: 'utf8', timeout: 30_000 });
  if (execution.error) throw execution.error;
  if (execution.status !== 0 && execution.status !== 1) {
    throw new Error(`Unexpected Vitest exit code ${execution.status}\n${execution.stderr}`);
  }

  const result = JSON.parse(readFileSync(resultFile, 'utf8'));
  if (result.numFailedTests === 0 && execution.status !== 0) {
    throw new Error(`Vitest failed outside a test assertion\n${execution.stderr}`);
  }
  return Object.fromEntries(suites.map((suite) => {
    const entry = result.testResults.find((test) => basename(test.name) === suite);
    const assertions = entry?.assertionResults ?? [];
    if (!assertions.length) throw new Error(`Vitest collected no assertions for ${suite}`);
    return [suite, {
      total: assertions.length,
      failures: assertions.filter((test) => test.status === 'failed').map((test) => test.fullName),
      passed: assertions.filter((test) => test.status === 'passed').length,
    }];
  }));
}

function grade(caseNames, testFiles) {
  const fixtureName = basename(fixturePath(caseNames[0]));
  const source = caseNames.map((name) => readFileSync(fixturePath(name), 'utf8').replaceAll('\r\n', '\n')).join('\n');
  const suites = testFiles.map((file) => basename(file));
  const started = performance.now();
  mkdirSync(workspace, { recursive: true });
  const scratch = mkdtempSync(join(workspace, 'grade-'));
  try {
    for (const [index, suite] of suites.entries()) copyFileSync(testFiles[index], join(scratch, suite));
    const clean = runSuites(scratch, suites, fixtureName, source);
    for (const suite of suites) {
      if (clean[suite].total !== clean[suite].passed) throw new Error(`${suite} must pass cleanly`);
    }

    const results = caseNames.flatMap((caseName) => cases[caseName].map(([check, original, replacement]) => {
      const name = `${caseName}/${check}`;
      if (source.split(original).length !== 2) throw new Error(`Expected one match for ${name}`);
      const outcome = runSuites(scratch, suites, fixtureName, source.replace(original, replacement));
      for (const suite of suites) {
        const { total, passed, failures } = outcome[suite];
        if (total !== clean[suite].total || passed + failures.length !== total) {
          throw new Error(`Incomplete execution for ${suite} on ${name}`);
        }
      }
      return { name, outcome };
    }));
    const caught = Object.fromEntries(suites.map((suite) => [
      suite, results.filter(({ outcome }) => outcome[suite].failures.length > 0).length,
    ]));
    console.log(JSON.stringify({ clean, caught, results, elapsedMs: Math.round(performance.now() - started) }, null, 2));
    return Object.values(caught).every((count) => count === results.length);
  } finally {
    for (const file of [...suites, fixtureName, 'result.json']) rmSync(join(scratch, file), { force: true });
    rmdirSync(scratch);
  }
}

const [command, caseName, target, ...extra] = process.argv.slice(2);
if (command === 'replay' && !caseName) {
  const tests = ['baseline.test.ts', 'with-skill.test.ts'].map((suite) => join(workspace, 'iteration-1', suite));
  if (!grade(['unique-labels', 'cache-expiry-clock', 'debouncer-timers'], tests)) process.exitCode = 1;
} else if (command === 'prepare' && Object.hasOwn(cases, caseName) && target && !extra.length) {
  mkdirSync(target, { recursive: true });
  const source = fixturePath(caseName);
  copyFileSync(source, join(target, basename(source)), constants.COPYFILE_EXCL);
} else if (command === 'grade' && Object.hasOwn(cases, caseName) && target?.endsWith('.test.ts') && !extra.length) {
  if (!grade([caseName], [target])) process.exitCode = 1;
} else {
  console.error('Usage: harness.mjs prepare <case> <directory> | grade <case> <file.test.ts> | replay');
  process.exitCode = 2;
}
