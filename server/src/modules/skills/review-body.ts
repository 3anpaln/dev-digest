import { wrapUntrusted } from '@devdigest/reviewer-core';
import type { skills } from '../../db/schema.js';
import { isStudioSkill } from './repository.js';

export function reviewSkillBody(skill: Pick<typeof skills.$inferSelect, 'body' | 'source' | 'evidenceFiles' | 'conventionOrigin'>): string {
  return isStudioSkill(skill) ? skill.body : wrapUntrusted('legacy-skill', skill.body);
}
