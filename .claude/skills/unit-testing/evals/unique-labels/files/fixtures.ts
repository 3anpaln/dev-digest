export function uniqueLabels(labels: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const label of labels) {
    const trimmed = label.trim();
    const key = trimmed.toLowerCase();
    if (key === '' || seen.has(key)) continue;

    seen.add(key);
    result.push(trimmed);
  }

  return result;
}
