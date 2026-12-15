import type {
  EvalCaseArchive, EvalCaseConfirm, EvalCaseEdit, EvalDatasetOwner, EvalExpectation, EvalFixture, EvalManualCase, EvalConversion,
} from '@devdigest/shared';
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

  async create(actor: EvalActor, input: z.infer<typeof EvalManualCase>) {
    await this.store.requireRole(actor, true);
    await this.store.ownerName(actor.workspaceId, input.owner);
    if (input.owner.kind !== 'skill') throw new ValidationError('Manual cases belong to skills.');
    const fixture = {
      rawDiff: input.rawDiff,
      metadata: { title: input.title, description: input.description },
      context: {},
      omissions: ['Source review enrichment'],
    };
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
