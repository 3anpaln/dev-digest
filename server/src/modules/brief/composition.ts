import { BriefPath, Intent } from '@devdigest/shared';
import type { Container } from '../../platform/container.js';
import { buildBlastRadius } from '../blast/service.js';
import { resolveFeatureModel } from '../settings/feature-models.js';
import { briefGenerator } from './generate.js';
import type { Attachment, BriefScope, BriefSnapshot } from './ports.js';
import { BriefService } from './service.js';
import { briefStorage } from './storage.js';

async function* attachments(container: Container, { workspaceId }: BriefScope, { pull }: BriefSnapshot): AsyncGenerator<Attachment | null> {
  const revision = pull.baseSha;
  if (!revision) return;
  const contributors = new Map<string, Attachment['agents']>();
  const agents = await container.agentsRepo.listEnabled(workspaceId);
  for (const { id, name } of agents.sort((a, b) => a.id.localeCompare(b.id, 'en'))) {
    try {
      const skills = (await container.agentsRepo.linkedSkills(workspaceId, id))
        .map(({ skill }) => skill).filter(({ enabled }) => enabled);
      const selections = await container.projectContext.captureSelection(workspaceId, pull.repoId, id, skills);
      for (const { path } of selections) {
        if (!BriefPath.safeParse(path).success) {
          yield null;
          continue;
        }
        const list = contributors.get(path) ?? [];
        list.push({ id, name });
        contributors.set(path, list);
      }
    } catch {
      yield null;
    }
  }

  const candidates = [...contributors].sort(([a], [b]) => a.localeCompare(b, 'en'));
  // Limit processing of missing and non-contributing documents as well as output size.
  for (const [path, agentsForPath] of candidates.slice(0, 64)) {
    try {
      const document = await container.projectContext.readDocument(workspaceId, pull.repoId, revision, path);
      yield { ...document, agents: agentsForPath };
    } catch {
      yield null;
    }
  }
  if (candidates.length > 64) yield null;
}

export function createBriefService(container: Container) {
  const store = briefStorage(container.db);
  const generate = briefGenerator({
    async evidence(scope, snapshot) {
      const [savedIntent, result] = await Promise.all([
        container.intent.readSaved(snapshot.pull),
        snapshot.files.length || snapshot.complete
          ? container.repoIntel.getBlastRadius(snapshot.pull.repoId, snapshot.files.map(({ path }) => path)).catch(() => null)
          : null,
      ]);
      const intent = savedIntent && !savedIntent.stale ? Intent.safeParse(savedIntent) : null;
      const usable = result?.indexStatus === 'full' ||
        (result?.indexStatus === 'partial' && (result.changedSymbols.length > 0 || result.callers.length > 0));
      return {
        intent: intent?.success ? intent.data : null,
        blast: usable && result ? buildBlastRadius(result, snapshot.complete) : null,
        attachments: attachments(container, scope, snapshot),
      };
    },
    model: (workspaceId) => resolveFeatureModel(container, workspaceId, 'risk_brief'),
    provider: (provider) => container.llm(provider),
    capacity: ({ provider, model }) => container.projectContext.modelBudget(provider, model),
    tokens: (model, input) => container.projectContext.countTokens(model, input).tokens,
  });
  return new BriefService(store, store, generate);
}
