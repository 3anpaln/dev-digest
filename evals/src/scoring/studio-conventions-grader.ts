import { z } from "zod";
import type { Verdict } from "./llm-judge.js";

const finding = z.strictObject({
  file: z.string().min(1),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  explanation: z.string().trim().min(1).max(1200),
}).refine(({ startLine, endLine }) => startLine <= endLine);
const review = z.strictObject({ findings: z.array(finding).max(1) });
const judgment = z.strictObject({ passed: z.boolean(), evidence: z.string().trim() });

export type ExpectedReview = { file: string; startLine: number; endLine: number; practice: string } | null;
type Judge = (explanation: string, practice: string) => Promise<string>;

function parseJson(text: string): unknown {
  try { return JSON.parse(text); }
  catch { return undefined; }
}

export async function gradeStudioReview(text: string, expected: ExpectedReview, judge: Judge): Promise<{
  status: "pass" | "miss" | "judge_error";
  grounded: number;
  verdict?: Verdict;
}> {
  const parsed = review.safeParse(parseJson(text));
  if (!parsed.success) return { status: "miss", grounded: 0 };
  const [actual] = parsed.data.findings;
  if (!expected) return actual ? { status: "miss", grounded: 0 } : { status: "pass", grounded: 1 };
  if (!actual || actual.file !== expected.file || actual.startLine < expected.startLine || actual.endLine > expected.endLine) {
    return { status: "miss", grounded: 0 };
  }

  const result = judgment.safeParse(parseJson(await judge(actual.explanation, expected.practice)));
  if (!result.success || (result.data.passed && (!result.data.evidence || !actual.explanation.includes(result.data.evidence)))) {
    return { status: "judge_error", grounded: 1 };
  }
  const passed = Number(result.data.passed);
  return {
    status: passed ? "pass" : "miss",
    grounded: 1,
    verdict: { results: [{ practice: expected.practice, ...result.data }], passed, total: 1, score: passed },
  };
}
