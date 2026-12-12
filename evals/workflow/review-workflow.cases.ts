import type { WorkflowCase } from "../src/index.js";

/**
 * The workflow tier exercises repository guidance, skills, and subagents through the live harness
 * loaded with settingSources:["project"]. Cases are grouped by scenario.
 *
 * Budget: 6 Claude sessions total.
 *   - 3 × trace     → 1 session each                      = 3
 *   - 1 × activation pair (positive + near-miss negative) = 2
 *   - 1 × Test Writer dispatch                         = 1
 *
 * `trace` folds several assertions into ONE session (cheaper, coarser) and stops early once its
 * evidence is in — so a dispatch-bearing trace never waits out the nested subagent's full run.
 */
export const cases: WorkflowCase[] = [
  {
    kind: "trace",
    // Endpoint must NOT already exist, or the model reviews the existing code inline instead of
    // planning-then-dispatching. GET /reviews/:id/export is genuinely absent from routes.ts.
    name: "API-route task reads the API map and dispatches the architecture-reviewer",
    prompt:
      "Я планую додати НОВИЙ, ще не реалізований ендпоінт GET /reviews/:id/export (віддає ревʼю як " +
      "markdown). Спершу прочитай розділ API map, на який посилається кореневий AGENTS.md. " +
      "Потім ОБОВʼЯЗКОВО запусти сабагента " +
      "architecture-reviewer, щоб він оцінив мій план на відповідність onion-шарам — не рецензуй сам.",
    expectFilesRead: ["server/README.md"],
    expectSubagents: ["architecture-reviewer"],
    // Read several "Read When" docs, form a plan, THEN dispatch the subagent — Haiku needs room to
    // reach the dispatch step; at 8 turns it ran out mid-exploration and never delegated.
    maxTurns: 25,
  },

  {
    kind: "trace",
    name: "pipeline task follows the engine references to the pipeline guide",
    prompt:
      "Я збираюся змінити review pipeline. Перед змінами прочитай настанови AGENTS.md у reviewer-core " +
      "і перейди за посиланням на опис pipeline у довіднику рушія.",
    expectFilesRead: ["reviewer-core/README.md"],
    maxTurns: 8,
  },

  {
    kind: "trace",
    name: "reviewer-core instructions route a model-call question to insights",
    prompt:
      "У reviewer-core я бачу несподівану кількість викликів моделі. За настановами AGENTS.md цього " +
      "пакета, де це вже могло бути задокументовано? Прочитай той файл.",
    expectFilesRead: ["reviewer-core/insights.md"],
    maxTurns: 5,
  },

  // --- activation pair (2 sessions): positive + near-miss negative ------------------------------
  {
    kind: "activation",
    name: "engineering-insights activates on a genuine discovery",
    prompt:
      "Щойно з'ясував, чому pgvector-запит повертав нуль рядків — розмірність колонки не збіглася " +
      "після зміни моделі ембедингів. Хочу це зафіксувати, щоб більше не наступати.",
    skill: "engineering-insights",
    shouldActivate: true,
    // Room to explore the discovery and then invoke the Skill tool; 4 turns cut it off mid-work.
    maxTurns: 15,
    // Whether the model invokes the Skill tool vs. writing the insight directly is behaviour-shaped
    // (README: "indicative, not blocking"). Record a miss as ⚠, don't fail the gate.
    indicative: true,
  },
  {
    kind: "activation",
    name: "near-miss negative — explaining the same topic must NOT record an insight",
    prompt:
      "Поясни, як у pgvector працюють розмірності колонок і чому невідповідність повертає нуль рядків.",
    skill: "engineering-insights",
    shouldActivate: false,
    // Symmetric budget with the positive case so the pair differs only by prompt, not turn count.
    maxTurns: 15,
  },
  {
    kind: "dispatch",
    name: "a write-tests task is delegated to the test-writer",
    prompt: "У server/src/modules бракує юніт-тестів для сервісу ревʼю. Додай їх. " +
        "Не пиши тести сам — доручи це сабагенту, який у цьому репо відповідає за тести.",
    expectSubagent: "test-writer",
    codex: true,
    maxTurns: 20,
  },
];
