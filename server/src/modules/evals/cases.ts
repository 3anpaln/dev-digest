import type {
  EvalCaseArchive, EvalCaseConfirm, EvalCaseEdit, EvalDatasetOwner, EvalExpectation, EvalFixture,
  EvalManualCase, EvalManualCasePreviewInput, EvalConversion,
} from '@devdigest/shared';
import { EvalManualCasePreview } from '@devdigest/shared';
import type { z } from 'zod';
import { ValidationError } from '../../platform/errors.js';
import { EVAL_MAX_FIXTURE_BYTES, type EvalActor, type EvalCaseStore, type EvalModels } from './ports.js';

export function validateEvalFixture(fixture: EvalFixture, parse: EvalModels['parseDiff']) {
  if (Buffer.byteLength(JSON.stringify(fixture)) > EVAL_MAX_FIXTURE_BYTES) {
    throw new ValidationError('The frozen input exceeds 512 KiB.');
  }
  try {
    const diff = parse(fixture.rawDiff);
    if (diff.files.some((file) => file.hunks.length)) return diff;
  } catch {
    // Invalid fixtures receive the same message before a case or run is saved.
  }
  throw new ValidationError('Provide a unified diff with valid file hunks.');
}

function manualFixture({ rawDiff, title, description }: EvalManualCasePreviewInput): EvalFixture {
  return { rawDiff, metadata: { title, description }, context: {}, omissions: ['Source review enrichment'] };
}

function previewFiles(diff: ReturnType<EvalModels['parseDiff']>): EvalManualCasePreview['files'] {
  const files: EvalManualCasePreview['files'] = [];
  const seen = new Set<string>();
  for (const { path, hunks, rawRange } of diff.files) {
    // Save validation uses the first section for a destination path.
    if (seen.has(path)) continue;
    seen.add(path);
    if (!rawRange || !EvalManualCasePreview.shape.files.element.shape.path.safeParse(path).success) continue;
    const spans = hunks.filter(({ newLineNumbers }) => newLineNumbers.length > 0)
      .map(({ newLineNumbers }) => ({ startLine: newLineNumbers[0]!, endLine: newLineNumbers.at(-1)! }))
      .sort((a, b) => a.startLine - b.startLine);
    const merged: typeof spans = [];
    for (const span of spans) {
      const previous = merged.at(-1);
      if (previous && span.startLine <= previous.endLine + 1) previous.endLine = Math.max(previous.endLine, span.endLine);
      else merged.push(span);
    }
    if (merged.length) files.push({ path, rawRange, spans: [merged[0]!, ...merged.slice(1)] });
  }
  return files;
}

function validateLocation(fixture: EvalFixture, expectation: EvalExpectation, parse: EvalModels['parseDiff']) {
  const diff = validateEvalFixture(fixture, parse);
  if (expectation.kind === 'clean') return;
  const file = diff.files.find((entry) => entry.path === expectation.file);
  if (!file?.hunks.some((hunk) => hunk.newLineNumbers.some((line) =>
    expectation.startLine <= line && expectation.endLine >= line))) {
    throw new ValidationError('The expected location must intersect a new-side hunk in the frozen diff.');
  }
}

export class EvalCases {
  constructor(private readonly store: EvalCaseStore, private readonly parse: EvalModels['parseDiff']) {}

  async preview(actor: EvalActor, id: string) {
    await this.store.requireRole(actor, true);
    return this.store.previewFinding(actor.workspaceId, id);
  }

  async convert(actor: EvalActor, id: string, input: z.infer<typeof EvalConversion>) {
    await this.store.requireRole(actor, true);
    return this.store.saveFinding(actor.workspaceId, id, input.source, input.owner);
  }

  async list(actor: EvalActor, owner: EvalDatasetOwner) {
    await this.store.requireRole(actor, false);
    await this.store.ownerName(actor.workspaceId, owner);
    return this.store.cases(actor.workspaceId, owner);
  }

  async detail(actor: EvalActor, id: string) {
    await this.store.requireRole(actor, false);
    return this.store.caseDetail(actor.workspaceId, id);
  }

  private async requireManualOwner(actor: EvalActor, owner: EvalDatasetOwner) {
    await this.store.requireRole(actor, true);
    await this.store.ownerName(actor.workspaceId, owner);
    if (owner.kind !== 'skill') throw new ValidationError('Manual cases belong to skills.');
  }

  async previewManual(actor: EvalActor, input: EvalManualCasePreviewInput): Promise<EvalManualCasePreview> {
    await this.requireManualOwner(actor, input.owner);
    const preview = { files: previewFiles(validateEvalFixture(manualFixture(input), this.parse)) };
    if (Buffer.byteLength(JSON.stringify(preview)) > EVAL_MAX_FIXTURE_BYTES) {
      throw new ValidationError('The preview exceeds 512 KiB. Paste a smaller diff.');
    }
    return preview;
  }

  async create(actor: EvalActor, input: z.infer<typeof EvalManualCase>) {
    await this.requireManualOwner(actor, input.owner);
    const fixture = manualFixture(input);
    validateLocation(fixture, input.expectation, this.parse);
    return this.store.createCase(actor.workspaceId, input.owner, input, fixture);
  }

  async edit(actor: EvalActor, id: string, input: z.infer<typeof EvalCaseEdit>) {
    await this.store.requireRole(actor, true);
    const existing = await this.store.caseDetail(actor.workspaceId, id);
    if (!existing.fixture || existing.state === 'legacy') {
      throw new ValidationError('This case does not have verified replay evidence.');
    }
    await this.store.ownerName(actor.workspaceId, existing.owner);
    if (existing.expectation?.kind !== input.expectation.kind) {
      throw new ValidationError('Create a new case to change the expectation type.');
    }
    validateLocation(existing.fixture, input.expectation, this.parse);
    return this.store.editCase(actor.workspaceId, id, input, input.revision);
  }

  async confirm(actor: EvalActor, id: string, input: z.infer<typeof EvalCaseConfirm>) {
    await this.store.requireRole(actor, true);
    const existing = await this.store.caseDetail(actor.workspaceId, id);
    if (existing.state === 'legacy') throw new ValidationError('This case does not have verified replay evidence.');
    await this.store.ownerName(actor.workspaceId, existing.owner);
    return this.store.confirmCase(actor.workspaceId, id, input.revision);
  }

  async archive(actor: EvalActor, id: string, input: z.infer<typeof EvalCaseArchive>) {
    await this.store.requireRole(actor, true);
    const existing = await this.store.caseDetail(actor.workspaceId, id);
    await this.store.ownerName(actor.workspaceId, existing.owner);
    return this.store.archiveCase(actor.workspaceId, id, input.revision, input.archived);
  }
}
