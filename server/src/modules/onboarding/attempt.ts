import type { FeatureModelChoice } from '@devdigest/shared';

export const ONBOARDING_JOB_KIND = 'onboarding_generate';
export const QUEUE_TIMEOUT_MS = 300_000;
export const RUN_TIMEOUT_MS = 120_000;

export interface OnboardingTarget {
  workspaceId: string;
  repoId: string;
  branch: string;
  revision: string;
  indexedFiles: number;
  partial: boolean;
  model: FeatureModelChoice;
}

export interface OnboardingJob extends OnboardingTarget {
  id: string;
}
