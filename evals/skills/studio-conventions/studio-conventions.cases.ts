import type { ExpectedReview } from "../../src/scoring/studio-conventions-grader.js";

const file = "client/src/app/repos/[repoId]/pulls/[number]/page.tsx";
const prefix = `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n`;
const prompt = (diff: string) => `Review this unified diff for one actionable issue in a changed line. If there is none, return an empty findings array. Return raw JSON only: {"findings":[{"file":"repository-relative path","startLine":1,"endLine":1,"explanation":"issue and effect"}]}.

${prefix}${diff}`;

function targeted(name: string, source: string, diff: string, startLine: number, endLine: number, practice: string) {
  return { name, source, prompt: prompt(diff), expected: { file, startLine, endLine, practice } satisfies ExpectedReview,
    practices: [practice] };
}

export const cases = [
  targeted("reports a shared key on the overview siblings",
    "https://github.com/3anpaln/dev-digest/commit/6137adcd7d822828dcc0427e822f3ef8f1407ff5", `@@ -138,4 +139,6 @@
         {prId && (tab === "overview" || tab === "findings") && (
-          <IntentCard key={prId} prId={prId} reviewRunning={reviewRunning} revision={[pr.head_sha, pr.updated_at, listedPull?.head_sha, listedPull?.updated_at].join(":")} />
+          <IntentCard key={prId} prId={prId} reviewRunning={reviewRunning} revision={revision} />
+        )}
+        {prId && tab === "overview" && (
+          <OverviewTab key={prId} prBody={pr.body} prId={prId} revision={revision} repoId={repoId} repoFullName={repoFullName} />
         )}
-        {tab === "overview" && <OverviewTab prBody={pr.body} />}`,
    140, 143, "Identifies that the Intent and Overview siblings both use the PR ID as key and can collide when overview renders both."),
  targeted("reports the bare PR key added to the diff section",
    "https://github.com/3anpaln/dev-digest/commit/a7677d6d0d8b1db6e2417f98b3f60bb7c5e28396", `@@ -170,5 +170,6 @@
         {tab === "diff" && (
           <DiffTab
+            key={prId}
             prId={prId}
             filesCount={pr.files_count}
             files={pr.files}`,
    172, 172, "Explains that DiffTab uses a bare PR ID instead of a section-specific key that preserves distinct sibling identity while retaining the reset on PR change."),
  {
    name: "leaves the namespaced overview siblings clear",
    source: "https://github.com/3anpaln/dev-digest/commit/7ad4aa274fe85d6208bc723ab01ef73595fc95d4",
    prompt: prompt(`@@ -140,6 +140,6 @@
         {prId && (tab === "overview" || tab === "findings") && (
-          <IntentCard key={prId} prId={prId} reviewRunning={reviewRunning} revision={revision} />
+          <IntentCard key={\`intent:\${prId}\`} prId={prId} reviewRunning={reviewRunning} revision={revision} />
         )}
         {prId && tab === "overview" && (
-          <OverviewTab key={prId} prBody={pr.body} prId={prId} revision={revision} repoId={repoId} repoFullName={repoFullName} />
+          <OverviewTab key={\`overview:\${prId}\`} prBody={pr.body} prId={prId} revision={revision} repoId={repoId} repoFullName={repoFullName} />
         )}`),
    expected: null,
  },
];
