import { PrBrief, type FeatureModelChoice, type LLMProvider } from '@devdigest/shared';
import { BriefGenerationError } from './service.js';
import type { BriefEvidence, BriefScope, BriefSnapshot, ReportBrief } from './ports.js';
import { BriefOutput, buildBriefPrompt, byteLength } from './prompt.js';

interface GenerationPorts {
  evidence(scope: BriefScope, snapshot: BriefSnapshot): Promise<BriefEvidence>;
  model(workspaceId: string): Promise<FeatureModelChoice>;
  provider(id: FeatureModelChoice['provider']): Promise<LLMProvider>;
  capacity(choice: FeatureModelChoice): Promise<{ outputTokens: number; inputLimit: number | null }>;
  tokens(model: string, text: string): number;
}

export function briefGenerator(ports: GenerationPorts) {
  return async (scope: BriefScope, snapshot: BriefSnapshot, report: ReportBrief): Promise<PrBrief> => {
    const base = snapshot.pull.baseSha;
    if (!base) throw new BriefGenerationError('revision_changed');
    const choice = await ports.model(scope.workspaceId);
    let attempts = 0;
    let inputBytes = 0;
    let outcome = 'failed';

    const checkSerializedInput = (body: string) => {
      inputBytes = byteLength(body);
      if (!inputBytes || inputBytes > 32 * 1024) throw new BriefGenerationError('input_limit');
    };
    try {
      const llm = await ports.provider(choice.provider).catch(() => { throw new BriefGenerationError('model_unavailable'); });
      const [evidence, capacity] = await Promise.all([ports.evidence(scope, snapshot), ports.capacity(choice)]);
      const prompt = await buildBriefPrompt(snapshot, evidence);
      if (byteLength(JSON.stringify(prompt.messages)) > 24 * 1024) throw new BriefGenerationError('input_limit');

      const result = await llm.completeStructured({
        model: choice.model,
        schema: BriefOutput,
        schemaName: 'pr_brief',
        messages: prompt.messages,
        maxTokens: Math.min(capacity.outputTokens, 3_072),
        maxRetries: 0,
        transportRetries: 0,
        rejectTruncated: true,
        checkSerializedInput,
        checkInputBudget: (input) => {
          if (capacity.inputLimit !== null && ports.tokens(choice.model, input) > capacity.inputLimit) {
            throw new BriefGenerationError('input_limit');
          }
        },
        onAttemptDispatch: () => { attempts++; },
      });
      const grounded = prompt.ground(BriefOutput.parse(result.data));
      const brief = PrBrief.parse({
        ...grounded,
        base_sha: base,
        head_sha: snapshot.pull.headSha,
        summary: result.data.summary,
        intent: evidence.intent,
        blast: evidence.blast,
        history: { history: [] },
        evidence: prompt.coverage,
        attribution: prompt.attribution,
      });
      outcome = 'validated';
      return brief;
    } catch (error) {
      if (error instanceof BriefGenerationError) outcome = error.code;
      throw error;
    } finally {
      report({
        provider: choice.provider,
        model: choice.model.replace(/[^a-zA-Z0-9_.:/-]/g, '_').slice(0, 150),
        attempts, inputBytes, outcome,
      });
    }
  };
}
