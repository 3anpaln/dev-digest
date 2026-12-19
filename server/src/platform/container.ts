import type {
  AuthProvider,
  SecretsProvider,
  GitHubClient,
  GitClient,
  CodeIndex,
  Embedder,
  LLMProvider,
  ModelInfo,
} from '@devdigest/shared';
import type { AppConfig } from './config.js';
import type { Db } from '../db/client.js';
import { JobRunner } from './jobs.js';
import { runBus, type RunBus } from './sse.js';
import { LocalSecretsProvider } from '../adapters/secrets/local.js';
import { LocalNoAuthProvider } from '../adapters/auth/local.js';
import { OctokitGitHubClient } from '../adapters/github/octokit.js';
import { SimpleGitClient } from '../adapters/git/simple-git.js';
import { RipgrepCodeIndex } from '../adapters/codeindex/ripgrep.js';
import { OpenAIProvider, openAIModelLimits } from '../adapters/llm/openai.js';
import { AnthropicProvider, anthropicInputText } from '../adapters/llm/anthropic.js';
import { OpenAIEmbedder } from '../adapters/embedder/openai.js';
import { jsonSchemaInputText, OpenRouterProvider } from '@devdigest/reviewer-core';
import { estimateCost } from '../adapters/llm/pricing.js';
import { PriceBook } from './price-book.js';
import { ConfigError } from './errors.js';
import { AgentsRepository } from '../modules/agents/repository.js';
import { IntentService } from '../modules/pulls/intent.js';
import { ReviewRepository } from '../modules/reviews/repository.js';
import type { RepoIntel } from '../modules/repo-intel/types.js';
import { RepoIntelService } from '../modules/repo-intel/service.js';
import { type DepGraph, DepCruiseGraph } from '../adapters/depgraph/index.js';
import { type Tokenizer, TiktokenTokenizer } from '../adapters/tokenizer/index.js';
import { ProjectContextService } from '../modules/project-context/service.js';
import { ProjectContextPersistence } from '../modules/project-context/persistence.js';
import { DocumentPolicy } from '../modules/project-context/policy.js';
import { ProjectContextModelBudgets } from '../modules/project-context/model-budget.js';
import { ProjectContextTokenizer } from '../adapters/tokenizer/project-context.js';
import { projectContextGit } from '../adapters/git/project-context.js';
import { withTimeout } from './resilience.js';
import { OnboardingService } from '../modules/onboarding/service.js';
import { OnboardingPersistence } from '../modules/onboarding/persistence.js';
import { OnboardingWorker } from '../modules/onboarding/worker.js';
import { createTourGenerator } from '../modules/onboarding/generator.js';
import type { TourGit } from '../modules/onboarding/evidence.js';
import { resolveFeatureModel } from '../modules/settings/feature-models.js';
import { L06Experiments } from '../modules/evals/l06.js';
import { L06Repository } from '../modules/evals/l06-repository.js';
import { parseImports } from '../adapters/astgrep/index.js';
import { parseUnifiedDiff } from '../adapters/git/diff-parser.js';
import { EvalCases } from '../modules/evals/cases.js';
import { EvalRunRepository } from '../modules/evals/run-repository.js';
import { EvalRuns } from '../modules/evals/runs.js';
import { EvalWorker } from '../modules/evals/worker.js';
import type { EvalModels } from '../modules/evals/ports.js';

/**
 * DI container. One per app instance. Holds config, db, the JobRunner,
 * the SSE bus, and lazily-constructed adapters resolved through SecretsProvider.
 *
 * Tests construct a container with `overrides` to inject mock adapters; the
 * Services depend on these interfaces, not the concrete classes.
 */
export interface ContainerOverrides {
  secrets?: SecretsProvider;
  auth?: AuthProvider;
  github?: GitHubClient;
  git?: GitClient;
  codeIndex?: CodeIndex;
  embedder?: Embedder;
  /** Pre-built providers by id (skip key lookup). */
  llm?: Partial<Record<'openai' | 'anthropic' | 'openrouter', LLMProvider>>;
  /** repo-intel facade (T1.1+) — tests inject mock RepoIntel implementations. */
  repoIntel?: RepoIntel;
  /** repo-intel T3 adapters — only the indexer pipeline reads these. */
  depgraph?: DepGraph;
  tokenizer?: Tokenizer;
  projectContext?: ProjectContextService;
}

export class Container {
  readonly config: AppConfig;
  readonly db: Db;
  readonly secrets: SecretsProvider;
  readonly auth: AuthProvider;
  readonly jobs: JobRunner;
  readonly runBus: RunBus;

  private _git?: GitClient;
  private _github?: GitHubClient;
  private _codeIndex?: CodeIndex;
  private _embedder?: Embedder;
  private llmCache = new Map<string, LLMProvider>();

  // Shared repositories for cross-cutting entities (agents, reviews/pulls,
  // runs). Constructed here, in the composition root, so consuming modules use
  // `container.agentsRepo` instead of reaching into another module's folder.
  private _agentsRepo?: AgentsRepository;
  private _reviewRepo?: ReviewRepository;
  private _intent?: IntentService;
  private _repoIntel?: RepoIntel;
  private _depgraph?: DepGraph;
  private _tokenizer?: Tokenizer;
  private _priceBook?: PriceBook;
  private _projectContext?: ProjectContextService;
  private _onboarding?: OnboardingService;
  private _contextModelBudgets?: ProjectContextModelBudgets;
  private _evals?: { cases: EvalCases; runs: EvalRuns; worker: EvalWorker; l06: L06Experiments };
  private _evalModelCatalog?: { until?: number; models: Promise<ModelInfo[]> };

  constructor(
    config: AppConfig, db: Db, private overrides: ContainerOverrides = {},
    private readonly reportOnboardingJobError: (jobId: string) => void = () => {},
  ) {
    this.config = config;
    this.db = db;
    this.secrets = overrides.secrets ?? new LocalSecretsProvider(config.secretsPath);
    this.auth = overrides.auth ?? new LocalNoAuthProvider(db);
    this.runBus = runBus;
    this.jobs = new JobRunner(db);
  }

  get onboarding(): OnboardingService {
    if (this._onboarding) return this._onboarding;
    const store = new OnboardingPersistence(this.db);
    const git = this.git as GitClient & Partial<TourGit>;
    const generate = createTourGenerator({
      project: (job) => store.project(job),
      index: this.repoIntel,
      git: {
        listTourPaths: (...args) => {
          if (!git.listTourPaths) throw new Error('Revision-bound tour discovery is unavailable.');
          return git.listTourPaths(...args);
        },
        readTourFile: (...args) => {
          if (!git.readTourFile) throw new Error('Revision-bound tour file reads are unavailable.');
          return git.readTourFile(...args);
        },
      },
      llm: (provider) => this.llm(provider),
      runtimeImports: (path, source) => parseImports(path, source)
        .filter((entry) => !entry.isType).map((entry) => entry.source),
    });
    const worker = new OnboardingWorker(store, this.jobs, generate, this.reportOnboardingJobError);
    this._onboarding = new OnboardingService(store, this.repoIntel, this.config.repoIntelEnabled, {
      worker,
      branchHead: (repo, branch) => git.branchHead(repo, branch),
      model: (workspaceId) => resolveFeatureModel(this, workspaceId, 'onboarding'),
    });
    return this._onboarding;
  }

  recoverOnboardingAttempts() {
    return new OnboardingPersistence(this.db).recoverExpired();
  }

  get evals() {
    if (this._evals) return this._evals;
    const store = new EvalRunRepository(this.db, this.agentsRepo);
    const models: EvalModels = {
      catalog: (refresh) => {
        const cached = this._evalModelCatalog;
        if (cached && (cached.until === undefined || (!refresh && cached.until > Date.now()))) return cached.models;
        const providers = ['openai', 'anthropic', 'openrouter'] as const;
        const entry: NonNullable<Container['_evalModelCatalog']> = {
          models: Promise.all(providers.map(async (provider) => {
            try {
              const llm = await this.llm(provider);
              return await withTimeout(llm.listModels(), 2_000);
            } catch {
              return [];
            }
          })).then((lists) => {
            entry.until = Date.now() + 60_000;
            return lists.flat();
          }),
        };
        this._evalModelCatalog = entry;
        return entry.models;
      },
      llm: (provider) => this.llm(provider),
      estimate: (model, input, output) => {
        if (!model.pricing) return estimateCost(model.id, input, output);
        return (model.pricing.promptPerM * input + model.pricing.completionPerM * output) / 1_000_000;
      },
      // A UTF-8 byte allowance is conservative across the supported model tokenizers.
      tokens: (serialized) => Buffer.byteLength(serialized) + 64,
      requestInput: (provider, request) => provider === 'anthropic'
        ? anthropicInputText(request) : jsonSchemaInputText(request),
      parseDiff: (raw) => parseUnifiedDiff(raw, true),
    };
    const worker = new EvalWorker(store, models, (id, task) => this.jobs.scheduleManaged(id, task).done,
      (id) => this.reportOnboardingJobError(id));
    const l06 = new L06Experiments(new L06Repository(this.db), models,
      (id, task) => this.jobs.scheduleManaged(id, task).done, this.reportOnboardingJobError);
    return (this._evals = { cases: new EvalCases(store, models.parseDiff), runs: new EvalRuns(store, models, worker.schedule), worker, l06 });
  }

  get git(): GitClient {
    if (this.overrides.git) return this.overrides.git;
    this._git ??= new SimpleGitClient(this.config.cloneDir, {
      getToken: () => this.secrets.get('GITHUB_TOKEN'),
    });
    return this._git;
  }

  get agentsRepo(): AgentsRepository {
    return (this._agentsRepo ??= new AgentsRepository(this.db));
  }

  get reviewRepo(): ReviewRepository {
    return (this._reviewRepo ??= new ReviewRepository(this.db));
  }

  get intent(): IntentService {
    return (this._intent ??= new IntentService(this));
  }

  get codeIndex(): CodeIndex {
    if (this.overrides.codeIndex) return this.overrides.codeIndex;
    this._codeIndex ??= new RipgrepCodeIndex(this.git);
    return this._codeIndex;
  }

  /**
   * The repo-intel facade (T1.1). All higher-level features (reviews,
   * blast/onboarding migrations, phantom-gate) code against this interface.
   * Tests inject a mock via `ContainerOverrides.repoIntel`.
   */
  get repoIntel(): RepoIntel {
    if (this.overrides.repoIntel) return this.overrides.repoIntel;
    this._repoIntel ??= new RepoIntelService(this);
    return this._repoIntel;
  }

  /** Import-graph builder (dependency-cruiser). T3 indexer pipeline only. */
  get depgraph(): DepGraph {
    if (this.overrides.depgraph) return this.overrides.depgraph;
    this._depgraph ??= new DepCruiseGraph();
    return this._depgraph;
  }

  /** Token counter (js-tiktoken) for the repo-map budget search. */
  get tokenizer(): Tokenizer {
    if (this.overrides.tokenizer) return this.overrides.tokenizer;
    this._tokenizer ??= new TiktokenTokenizer();
    return this._tokenizer;
  }

  get projectContext(): ProjectContextService {
    if (this.overrides.projectContext) return this.overrides.projectContext;
    this._contextModelBudgets ??= new ProjectContextModelBudgets(
      (provider) => withTimeout(this.llm(provider).then((client) => client.listModels()), 750),
      (provider, model) => {
        const limits = provider === 'openai' ? openAIModelLimits(model) : undefined;
        return limits ? { id: model, ...limits } : undefined;
      },
    );
    return (this._projectContext ??= new ProjectContextService(
      new ProjectContextPersistence(this.db), projectContextGit(this.git), new DocumentPolicy(this.config.projectContextRoots),
      new ProjectContextTokenizer(), this._contextModelBudgets,
    ));
  }

  /**
   * Live OpenRouter pricing for cost attribution. The lister builds a bare
   * OpenRouter provider just for `/models` (no estimator needed) and degrades to
   * `[]` when no key is configured; the static `estimateCost` table is the
   * fallback for OpenAI/Anthropic and a cold/cold-failed cache.
   */
  get priceBook(): PriceBook {
    this._priceBook ??= new PriceBook(async () => {
      try {
        const key = await this.secrets.get('OPENROUTER_API_KEY');
        if (!key) return [];
        return await new OpenRouterProvider(key).listModels();
      } catch {
        return [];
      }
    }, estimateCost);
    return this._priceBook;
  }

  async github(): Promise<GitHubClient> {
    if (this.overrides.github) return this.overrides.github;
    if (this._github) return this._github;
    const token = await this.secrets.get('GITHUB_TOKEN');
    if (!token) throw new ConfigError('GITHUB_TOKEN is not configured');
    this._github = new OctokitGitHubClient(token);
    return this._github;
  }

  /** Resolve an LLM provider by id; constructs from the secret key, cached. */
  async llm(id: 'openai' | 'anthropic' | 'openrouter'): Promise<LLMProvider> {
    const injected = this.overrides.llm?.[id];
    if (injected) return injected;
    const cached = this.llmCache.get(id);
    if (cached) return cached;
    const provider = await this.buildLlm(id);
    this.llmCache.set(id, provider);
    return provider;
  }

  /**
   * S11 (security hardening) — a provider built from a CANDIDATE key,
   * neither read from nor written to the secrets store and not cached. Used
   * by "Test connection" so a typo is verified before it can overwrite a
   * working key.
   */
  async llmWithKey(id: 'openai' | 'anthropic' | 'openrouter', key: string): Promise<LLMProvider> {
    const injected = this.overrides.llm?.[id];
    if (injected) return injected;
    return this.buildLlm(id, key);
  }

  /** S11 — a GitHub client for a candidate token, not persisted or cached. */
  githubWithToken(token: string): GitHubClient {
    return this.overrides.github ?? new OctokitGitHubClient(token);
  }

  private async buildLlm(
    id: 'openai' | 'anthropic' | 'openrouter',
    keyOverride?: string,
  ): Promise<LLMProvider> {
    if (id === 'openai') {
      const key = keyOverride ?? (await this.secrets.get('OPENAI_API_KEY'));
      if (!key) throw new ConfigError('OPENAI_API_KEY is not configured');
      return new OpenAIProvider(key);
    }
    if (id === 'openrouter') {
      // Single OpenRouter provider lives in reviewer-core (shared with the CI
      // runner); inject the PriceBook so cost attribution uses LIVE OpenRouter
      // prices (with the static table as a fallback) rather than a hardcoded one.
      const key = keyOverride ?? (await this.secrets.get('OPENROUTER_API_KEY'));
      if (!key) throw new ConfigError('OPENROUTER_API_KEY is not configured');
      return new OpenRouterProvider(key, {
        estimateCost: (model, tokensIn, tokensOut) =>
          this.priceBook.estimate(model, tokensIn, tokensOut),
      });
    }
    const key = keyOverride ?? (await this.secrets.get('ANTHROPIC_API_KEY'));
    if (!key) throw new ConfigError('ANTHROPIC_API_KEY is not configured');
    return new AnthropicProvider(key);
  }

  async embedder(): Promise<Embedder> {
    // Injected embedders (tests) always win. Otherwise embeddings are gated by
    // config: when disabled we throw BEFORE constructing the OpenAI client, so
    // the app makes ZERO OpenAI requests. All callers wrap this in try/catch and
    // degrade gracefully (memory/RAG simply returns no hits).
    if (this.overrides.embedder) return this.overrides.embedder;
    if (!this.config.embeddingsEnabled) {
      throw new ConfigError('Embeddings are disabled (set EMBEDDINGS_ENABLED=true to enable memory/RAG)');
    }
    if (this._embedder) return this._embedder;
    const openai = await this.llm('openai');
    this._embedder = new OpenAIEmbedder(openai);
    return this._embedder;
  }

  /**
   * Drop cached provider clients so the next resolve picks up changed secrets.
   * Call after persisting a new API key/PAT via SecretsProvider.set.
   */
  invalidateSecretCaches(): void {
    this.llmCache.clear();
    this._evalModelCatalog = undefined;
    this._contextModelBudgets?.clear();
    this._github = undefined;
    this._embedder = undefined;
  }
}
