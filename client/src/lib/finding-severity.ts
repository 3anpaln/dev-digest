/** Lower ranks appear first in the review and diff views. */
export const SEVERITY_ORDER: Readonly<Record<string, number>> = {
  CRITICAL: 0,
  WARNING: 1,
  SUGGESTION: 2,
  INFO: 3,
};
