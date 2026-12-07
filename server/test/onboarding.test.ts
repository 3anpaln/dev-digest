import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { describe, expect, it, vi } from 'vitest';
import type { Container } from '../src/platform/container.js';
import { NotFoundError } from '../src/platform/errors.js';
import onboardingRoutes from '../src/modules/onboarding/routes.js';
import { OnboardingService } from '../src/modules/onboarding/service.js';
import { INDEXER_VERSION } from '../src/modules/repo-intel/constants.js';

const repoId = 'd836fc03-c678-41cc-bf12-be34bc756eb5';
const actor = { workspaceId: 'workspace-a', userId: 'viewer-a' };
const revision = 'a'.repeat(40);
const generatedAt = new Date('2026-12-07T12:00:00Z');
const state = {
  repoId, lastIndexedSha: revision, updatedAt: generatedAt, indexerVersion: INDEXER_VERSION,
  status: 'partial' as const, filesIndexed: 20, filesSkipped: 1, durationMs: 10,
};

describe('onboarding read', () => {
  it('returns partial readiness, an active attempt, and legacy regeneration state independently', async () => {
    const read = vi.fn().mockResolvedValue({
      role: 'viewer',
      saved: { json: { sections: [] }, generatedAt },
      attempt: { id: repoId, status: 'running', queuedAt: generatedAt, finishedAt: null },
    });
    const getIndexState = vi.fn().mockResolvedValue(state);
    const service = new OnboardingService({ read }, { getIndexState }, true);
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate('container', {
      onboarding: service,
      auth: {
        currentUser: async () => ({ id: actor.userId }),
        currentWorkspace: async () => ({ id: actor.workspaceId }),
      },
    } as unknown as Container);
    await app.register(onboardingRoutes);
    try {
      const invalid = await app.inject({ url: '/repos/invalid/onboarding' });
      expect(invalid.statusCode).toBe(400);
      expect(read).not.toHaveBeenCalled();

      const response = await app.inject({ url: `/repos/${repoId}/onboarding` });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        can_generate: false,
        readiness: 'partial',
        current_revision: revision,
        attempt: { id: repoId, status: 'running', queued_at: generatedAt.toISOString(), finished_at: null },
        saved: { status: 'regeneration_required', generated_at: generatedAt.toISOString() },
      });
      expect(read).toHaveBeenCalledWith(actor.workspaceId, actor.userId, repoId);
      expect(getIndexState).toHaveBeenCalledTimes(1);
      expect(getIndexState).toHaveBeenCalledWith(repoId);
    } finally {
      await app.close();
    }
  });

  it('rejects repositories outside the authorized scope before reading the index', async () => {
    const getIndexState = vi.fn();
    const service = new OnboardingService({ read: async () => undefined }, { getIndexState }, true);
    await expect(service.read(actor, repoId)).rejects.toThrow(NotFoundError);
    expect(getIndexState).not.toHaveBeenCalled();
  });

  it('keeps the published tour visible with a failed attempt and the index disabled', async () => {
    const tour = {
      version: 1, branch: 'main', revision, indexed_files: 20, partial: false,
      sections: {
        architecture: { overview: 'Example', diagram: null },
        critical_paths: [], setup: [], reading_path: [], first_tasks: [],
      },
      notices: {},
    };
    const read = vi.fn().mockResolvedValue({
      role: 'member', saved: { json: tour, generatedAt },
      attempt: { id: repoId, status: 'failed', queuedAt: generatedAt, finishedAt: generatedAt },
    });
    const getIndexState = vi.fn();
    const service = new OnboardingService({ read }, { getIndexState }, false);
    await expect(service.read(actor, repoId)).resolves.toMatchObject({
      can_generate: true, readiness: 'disabled', current_revision: null,
      attempt: { status: 'failed' },
      saved: { status: 'ready', generated_at: generatedAt.toISOString(), tour },
    });
    expect(getIndexState).not.toHaveBeenCalled();
  });
});
