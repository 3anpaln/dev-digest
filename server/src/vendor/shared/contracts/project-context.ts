import { z } from 'zod';

const DocumentPath = z.string().min(1);
const Revision = z.string().min(1);
const TokenCount = z.number().int().nonnegative();
const InputLimit = TokenCount.nullable();

export const ProjectContextTargetType = z.enum(['agent', 'skill']);
export type ProjectContextTargetType = z.infer<typeof ProjectContextTargetType>;

const CatalogDocument = z.object({
  path: DocumentPath,
  type: z.string().min(1),
});

export const ProjectContextCatalog = z.object({
  revision: Revision,
  documents: z.array(CatalogDocument.extend({ used_by: z.array(z.object({ id: z.string(), name: z.string() })).optional() })),
  capped: z.boolean(),
  can_edit: z.boolean(),
  summary: z.object({
    total_tokens: TokenCount,
    counted_documents: TokenCount,
    updated_at: z.string().datetime(),
  }).optional(),
});
export type ProjectContextCatalog = z.infer<typeof ProjectContextCatalog>;

export const ProjectContextDocument = CatalogDocument.extend({
  revision: Revision,
  content: z.string(),
  tokens: TokenCount,
  estimated: z.boolean(),
});
export type ProjectContextDocument = z.infer<typeof ProjectContextDocument>;

export const ProjectContextSelection = z.object({
  paths: z.array(DocumentPath),
});
export type ProjectContextSelection = z.infer<typeof ProjectContextSelection>;

export const ProjectContextEstimateInput = ProjectContextSelection.extend({
  model: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),
  pullId: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  skillIds: z.array(z.string().min(1)).optional(),
});
export type ProjectContextEstimateInput = z.infer<typeof ProjectContextEstimateInput>;

const DocumentTokens = z.object({
  path: DocumentPath,
  tokens: TokenCount,
});

export const ProjectContextEstimate = z.object({
  revision: Revision.nullable(),
  tokens: TokenCount,
  estimated: z.boolean(),
  input_limit: InputLimit,
  advisory_threshold: TokenCount.nullable(),
  issues: z.array(z.object({ path: DocumentPath, message: z.string() })),
  documents: z.array(DocumentTokens),
});
export type ProjectContextEstimate = z.infer<typeof ProjectContextEstimate>;

export const ProjectContextDraft = z.object({
  path: DocumentPath,
  content: z.string(),
  base_revision: Revision.nullable(),
  version: z.number().int().positive(),
});
export type ProjectContextDraft = z.infer<typeof ProjectContextDraft>;

export const ProjectContextDraftInput = ProjectContextDraft.extend({
  version: ProjectContextDraft.shape.version.nullable(),
});
export type ProjectContextDraftInput = z.infer<typeof ProjectContextDraftInput>;

export const ProjectContextEvidence = z.object({
  revision: Revision,
  block_tokens: z.object({ tokens: TokenCount, estimated: z.boolean() }).optional(),
  documents: z.array(DocumentTokens.extend({
    estimated: z.boolean(),
    content: z.string(),
  })),
  input_limit: InputLimit,
  advisory_threshold: TokenCount.nullable(),
});
export type ProjectContextEvidence = z.infer<typeof ProjectContextEvidence>;
