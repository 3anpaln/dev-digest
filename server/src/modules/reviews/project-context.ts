import type { ProjectContextEvidence, Provider } from '@devdigest/shared';
import { serializeProjectContext } from '@devdigest/reviewer-core';
import { AppError } from '../../platform/errors.js';
import { projectContextProcessingBudget } from '../project-context/service.js';

export interface RunAttachment {
  path: string;
  source: { kind: 'agent' | 'skill'; name?: string };
}

interface ContextReader {
  readDocument(workspaceId: string, repoId: string, revision: string, path: string): Promise<{ content: string }>;
  modelBudget(provider: Provider, model: string): Promise<{
    inputLimit: number | null;
    advisoryThreshold: number | null;
    outputTokens: number;
  }>;
  countTokens(model: string, text: string): { tokens: number; estimated: boolean };
}

function attachmentLocation({ source }: RunAttachment): string {
  return source.kind === 'skill'
    ? `skill "${source.name}" under Skills → Project context to use`
    : 'this agent under Agents → Context';
}

export async function resolveReviewContext(reader: ContextReader, input: {
  workspaceId: string;
  repoId: string;
  revision: string | null | undefined;
  provider: Provider;
  model: string;
  attachments: readonly RunAttachment[];
  report: (message: string) => void;
}) {
  const { workspaceId, repoId, revision, provider, model, attachments, report } = input;
  const [first] = attachments;
  if (!first) return undefined;
  if (!revision) {
    throw new Error(
      `Project Context could not read "${first.path}" because the PR base commit is unavailable. Refresh the PR or detach or replace the attachment in ${attachmentLocation(first)}.`,
    );
  }

  const documents = [];
  const countDocumentBytes = projectContextProcessingBudget(
    attachments.map(({ path }) => path),
    'Reduce attachments in Agents → Context or in each enabled skill’s Project context to use section.',
  );
  for (const attachment of attachments) {
    let content: string;
    try {
      ({ content } = await reader.readDocument(workspaceId, repoId, revision, attachment.path));
    } catch (error) {
      const detail = error instanceof AppError ? error.message : 'The document is unreadable';
      throw new Error(
        `Project Context could not read "${attachment.path}" at PR base ${revision} (${detail}). Detach or replace it in ${attachmentLocation(attachment)}.`,
      );
    }
    countDocumentBytes(content);
    documents.push({ path: attachment.path, content });
  }

  const { inputLimit, advisoryThreshold, outputTokens } = await reader.modelBudget(provider, model);
  if (inputLimit === null) report('Project Context input budget is unverified for this model.');
  const included = serializeProjectContext(documents);
  const evidence: ProjectContextEvidence = {
    revision,
    block_tokens: reader.countTokens(model, included.block ?? ''),
    documents: included.documents.map((document) => ({ ...document, ...reader.countTokens(model, document.content) })),
    input_limit: inputLimit,
    advisory_threshold: advisoryThreshold,
  };
  const checkInputBudget = inputLimit === null ? undefined : (request: string) => {
    const { tokens } = reader.countTokens(model, request);
    if (tokens > inputLimit) {
      throw new Error(
        `Project Context review input is estimated at ${tokens} tokens. The model input limit is ${inputLimit} tokens. Reduce attachments in Agents → Context or in each enabled skill’s Project context to use section.`,
      );
    }
  };
  return { documents, evidence, outputTokens, checkInputBudget };
}
