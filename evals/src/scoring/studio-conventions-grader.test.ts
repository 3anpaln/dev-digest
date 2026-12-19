import { expect, it, vi } from "vitest";
import { gradeStudioReview } from "./studio-conventions-grader.js";

const expected = { file: "src/page.tsx", startLine: 20, endLine: 23, practice: "Reports the duplicate section key." };
const finding = { file: expected.file, startLine: 23, endLine: 23, explanation: "Two siblings reuse the same key." };
const output = (...findings: object[]) => JSON.stringify({ findings });

it("rejects malformed, extra, missing, wrong-file and out-of-range findings before judging", async () => {
  const judge = vi.fn();
  for (const response of ["not JSON", output(), output(finding, finding), output({ ...finding, file: "elsewhere.ts" }),
    output({ ...finding, endLine: 24 }), output({ ...finding, startLine: 24 })]) {
    // Invalid output fails the mechanical gate and never spends a judge call.
    expect(await gradeStudioReview(response, expected, judge)).toEqual({ status: "miss", grounded: 0 });
  }
  expect(judge).not.toHaveBeenCalled();
});

it("grades the compliant lookalike mechanically", async () => {
  const judge = vi.fn();
  // The clean control receives credit only for an empty result.
  expect(await gradeStudioReview(output(), null, judge)).toEqual({ status: "pass", grounded: 1 });
  expect(await gradeStudioReview(output(finding), null, judge)).toEqual({ status: "miss", grounded: 0 });
  expect(judge).not.toHaveBeenCalled();
});

it("requires semantics and quoted evidence at a mechanically valid location", async () => {
  const judge = vi.fn().mockResolvedValueOnce('{"passed":false,"evidence":""}')
    .mockResolvedValueOnce('{"passed":true,"evidence":"invented quote"}')
    .mockResolvedValueOnce('{"passed":true,"evidence":"reuse the same key"}');
  // A same-location review about a different defect earns no semantic credit.
  expect((await gradeStudioReview(output({ ...finding, explanation: "The spacing is wrong." }), expected, judge)).status).toBe("miss");
  // Invalid judge evidence is distinguishable from a reviewer miss.
  expect((await gradeStudioReview(output(finding), expected, judge)).status).toBe("judge_error");
  // A finding on the inclusive last line can pass with grounded evidence.
  expect((await gradeStudioReview(output(finding), expected, judge)).status).toBe("pass");
  expect(judge).toHaveBeenCalledTimes(3);
});
