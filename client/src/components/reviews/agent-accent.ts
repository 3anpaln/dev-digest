const accents = ["blue", "violet", "amber", "cyan", "magenta", "indigo"] as const;

export function agentAccent(agentId: string): (typeof accents)[number] {
  let hash = 0;
  for (const character of agentId) {
    hash = Math.imul(hash, 31) + character.charCodeAt(0);
  }
  return accents[(hash >>> 0) % accents.length]!;
}
