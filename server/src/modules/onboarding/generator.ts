import { z } from 'zod';
import { OnboardingTour, type LLMProvider, type Provider } from '@devdigest/shared';
import { loadPromptTemplate } from '../../platform/prompts.js';
import { wrapUntrusted } from '../../platform/prompt.js';
import type { RepoIntel } from '../repo-intel/types.js';
import type { OnboardingJob } from './attempt.js';
import { collectEvidence, containsCredential, promptEvidence, type TourGit } from './evidence.js';

const SECTION_ORDER = ['architecture', 'critical_paths', 'setup', 'reading_path', 'first_tasks'] as const;
const Text = z.string().max(1_000);
const Id = z.string().max(12);
const References = z.array(Id).max(8);
const Proposal = z.object({
  section_order: z.array(z.enum(SECTION_ORDER)).length(5),
  architecture: z.object({ overview: Text, files: References }).strict(),
  critical_paths: z.array(z.object({ title: Text, description: Text, files: References }).strict()).max(8),
  setup: z.array(z.object({ command: Id, description: Text }).strict()).max(12),
  reading_path: z.array(z.object({ file: Id, description: Text }).strict()).max(8),
  first_tasks: z.array(z.object({ title: Text, action: Text, completion: Text, files: References }).strict()).max(5),
}).strict();

interface TourProject {
  owner: string;
  name: string;
  branch: string;
}

interface GeneratorPorts {
  project(job: OnboardingJob): Promise<TourProject | undefined>;
  index: Pick<RepoIntel, 'getTourSnapshot'>;
  git: TourGit;
  llm(provider: Provider): Promise<Pick<LLMProvider, 'completeStructured'>>;
  runtimeImports(path: string, source: string): string[];
}

const MAX_PAYLOAD_BYTES = 32 * 1024;

function checkSize(text: string) {
  if (Buffer.byteLength(text) > MAX_PAYLOAD_BYTES) throw new Error('Onboarding model payload exceeds its byte limit.');
}

export function createTourGenerator(ports: GeneratorPorts) {
  return async (job: OnboardingJob, signal: AbortSignal): Promise<OnboardingTour> => {
    const [repo, snapshot] = await Promise.all([
      ports.project(job), ports.index.getTourSnapshot?.(job.repoId, job.revision),
    ]);
    if (!repo || repo.branch !== job.branch || !snapshot ||
        snapshot.state.filesIndexed !== job.indexedFiles || (snapshot.state.status === 'partial') !== job.partial) {
      throw new Error('The pinned repository index is unavailable.');
    }
    const evidence = promptEvidence(await collectEvidence(ports.git, repo, job.revision, snapshot, signal, ports.runtimeImports));
    signal.throwIfAborted();
    if (!evidence.files.length) return assembleTour(job, evidence);
    const messages = [
      { role: 'system' as const, content: await loadPromptTemplate('onboarding.system.md') },
      { role: 'user' as const, content: wrapUntrusted('repository_evidence', JSON.stringify(evidence)) },
    ];
    checkSize(JSON.stringify(messages));
    const model = await ports.llm(job.model.provider);
    signal.throwIfAborted();
    const result = await model.completeStructured({
      messages, model: job.model.model, schema: Proposal, schemaName: 'onboarding_tour',
      maxTokens: 4_096, maxRetries: 0, timeoutMs: 75_000, rejectTruncated: true,
      checkInputBudget: checkSize, checkCancelled: () => signal.throwIfAborted(),
    });
    checkSize(result.raw);
    const proposal = Proposal.parse(result.data);
    checkSize(JSON.stringify(proposal));
    if (!SECTION_ORDER.every((kind, i) => proposal.section_order[i] === kind)) throw new Error('Invalid onboarding section order.');
    const tour = assembleTour(job, evidence, proposal);
    checkSize(JSON.stringify(tour));
    return tour;
  };
}

function assembleTour(job: OnboardingJob, evidence: ReturnType<typeof promptEvidence>, proposal?: z.infer<typeof Proposal>): OnboardingTour {
  const byId = new Map(evidence.files.map((file) => [file.id, file]));
  const commands = new Map(evidence.commands.map((command) => [command.id, command]));
  const links = (ids: string[]) => [...new Set(ids)].flatMap((id) => {
    const file = byId.get(id);
    return file ? [{ label: file.path, path: file.path }] : [];
  });
  const prose = (text: string) => text.trim() && !containsCredential(text) && !/[<>]/.test(text);
  const overview = proposal?.architecture.overview ?? '';
  const architecture = links(proposal?.architecture.files ?? []).length && prose(overview) ? overview : '';
  const critical_paths = (proposal?.critical_paths ?? []).flatMap(({ title, description, files }) => {
    const verified = links(files);
    return verified.length && prose(title) && prose(description) ? [{ title, description, files: verified }] : [];
  });
  const setup = (proposal?.setup ?? []).flatMap(({ command: id, description }) => {
    const command = commands.get(id);
    const [source] = command ? links([command.file]) : [];
    return command && source && prose(description) ? [{ command: command.command, description, source }] : [];
  });
  const seen = new Set<string>();
  const reading_path = (proposal?.reading_path ?? []).flatMap(({ file, description }) => {
    const [link] = links([file]);
    if (!link || !prose(description) || seen.has(file)) return [];
    seen.add(file);
    return [{ ...link, description }];
  });
  const first_tasks = (proposal?.first_tasks ?? []).flatMap(({ title, action, completion, files }) => {
    const verified = links(files);
    return verified.length && prose(title) && prose(action) && prose(completion)
      ? [{ title, description: action, completion, files: verified }] : [];
  });
  const diagramEdges = evidence.edges.flatMap(({ from, to }) => {
    const left = byId.get(from)?.path;
    const right = byId.get(to)?.path;
    const safe = /^[\w./ @+-]+$/;
    return left && right && safe.test(left) && safe.test(right)
      ? [`  ${from}["${left}"] --> ${to}["${right}"]`] : [];
  });
  const diagram = diagramEdges.length ? ['flowchart LR', ...diagramEdges].join('\n') : null;
  const notices: OnboardingTour['notices'] = {};
  if (!architecture) notices.architecture = 'The available evidence does not establish the project architecture.';
  if (!critical_paths.length) notices.critical_paths = 'No key flows could be verified from the indexed source.';
  if (!setup.length) notices.setup = 'No local setup commands could be verified in the repository documentation.';
  if (!reading_path.length) notices.reading_path = 'No guided reading sequence could be verified.';
  if (!first_tasks.length) notices.first_tasks = 'The available evidence does not support a specific first task.';
  return {
    version: 1, branch: job.branch, revision: job.revision, indexed_files: job.indexedFiles, partial: job.partial,
    sections: { architecture: { overview: architecture, diagram }, critical_paths, setup, reading_path, first_tasks },
    notices,
  };
}
