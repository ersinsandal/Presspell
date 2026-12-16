/** A deep link only identifies a job on the currently paired server and workspace. */
export function storyJobFromUrl(input: string): string | null {
  const match = /^presspell:\/\/story\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(input);
  return match?.[1]?.toLowerCase() ?? null;
}
