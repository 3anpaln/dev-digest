import type { BlastRadiusResponse, BriefRevision, Intent, PrBrief } from '@devdigest/shared';

export interface BriefScope {
  workspaceId: string;
  prId: string;
}

export interface BriefFile {
  path: string;
  additions: number;
  deletions: number;
  patch: string | null;
  status: string | null;
  blob: { owner: string; repo: string; revision: string } | null;
}

export interface BriefSnapshot {
  pull: {
    id: string;
    repoId: string;
    base: string;
    baseSha: string | null;
    headSha: string;
    title: string;
    body: string | null;
    additions: number;
    deletions: number;
    filesCount: number;
  };
  repo: { owner: string; name: string };
  files: BriefFile[];
  verified: boolean;
  complete: boolean;
}

export type ReportBrief = (data: Record<string, string | number>) => void;

export interface BriefStore {
  read(scope: BriefScope): Promise<{ revision: BriefRevision; json: unknown } | undefined>;
  publish(scope: BriefScope, brief: PrBrief, eligible: () => boolean): Promise<boolean>;
}

export interface BriefSnapshotReader {
  snapshot(scope: BriefScope): Promise<BriefSnapshot | undefined>;
}

export interface Attachment {
  path: string;
  type: string;
  content: string;
  agents: { id: string; name: string }[];
}

export interface BriefEvidence {
  intent: Intent | null;
  blast: BlastRadiusResponse | null;
  attachments: AsyncIterable<Attachment | null>;
}

export function sameRevision(a: BriefRevision, b: BriefRevision) {
  return a.base_sha === b.base_sha && a.head_sha === b.head_sha;
}
