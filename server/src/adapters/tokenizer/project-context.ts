import { Tiktoken, getEncodingNameForModel, type TiktokenBPE, type TiktokenEncoding, type TiktokenModel } from 'js-tiktoken/lite';
import gpt2 from 'js-tiktoken/ranks/gpt2';
import r50k from 'js-tiktoken/ranks/r50k_base';
import p50k from 'js-tiktoken/ranks/p50k_base';
import p50kEdit from 'js-tiktoken/ranks/p50k_edit';
import cl100k from 'js-tiktoken/ranks/cl100k_base';
import o200k from 'js-tiktoken/ranks/o200k_base';
import type { ContextTokenCounter } from '../../modules/project-context/ports.js';
import { approxTokens } from './index.js';

const ranks: Record<TiktokenEncoding, TiktokenBPE> = {
  gpt2, r50k_base: r50k, p50k_base: p50k, p50k_edit: p50kEdit, cl100k_base: cl100k, o200k_base: o200k,
};

function exactCountingFits(text: string, pattern: string): boolean {
  // The JavaScript BPE merge scans each pre-tokenized piece repeatedly. Bound
  // both the worst individual piece and the total work across the input.
  let work = 0;
  for (const [piece] of text.matchAll(new RegExp(pattern, 'ug'))) {
    const bytes = Buffer.byteLength(piece, 'utf8');
    work += bytes * bytes;
    if (bytes > 384 || work > 12_000_000) return false;
  }
  return true;
}

export class ProjectContextTokenizer implements ContextTokenCounter {
  private readonly encoders = new Map<TiktokenEncoding, Tiktoken>();

  count(model: string | undefined, text: string): { tokens: number; estimated: boolean } {
    if (!text) return { tokens: 0, estimated: false };
    if (model) {
      try {
        const name = model.replace(/^openai\//, '').split(':')[0] as TiktokenModel;
        const encoding = getEncodingNameForModel(name);
        const rank = ranks[encoding];
        if (!exactCountingFits(text, rank.pat_str)) {
          return { tokens: Buffer.byteLength(text, 'utf8'), estimated: true };
        }
        let encoder = this.encoders.get(encoding);
        if (!encoder) {
          encoder = new Tiktoken(rank);
          this.encoders.set(encoding, encoder);
        }
        return { tokens: encoder.encode(text, [], []).length, estimated: false };
      } catch {
        // Models without a locally supported tokenization use an estimate.
      }
    }
    return { tokens: approxTokens(text), estimated: true };
  }
}
