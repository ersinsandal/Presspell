const sensitive = /(?<![\p{L}\p{N}])(vefat|taziye|ölüm|ölü|kaza|yaralı|çocuk|intihar)(?![\p{L}\p{N}])/u;
export function isSensitiveNews(title: string, category: string | null): boolean {
  return sensitive.test(`${title} ${category ?? ''}`.normalize('NFKC').toLocaleLowerCase('tr-TR'));
}
export function stablePolicyJson(value: unknown): string {
  const ordered = (input: unknown): unknown => Array.isArray(input) ? input.map(ordered) : input && typeof input === 'object' ? Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, ordered(item)])) : input;
  return JSON.stringify(ordered(value));
}
