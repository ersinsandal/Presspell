export type PublicationSource = { name?: string; state?: string; rssEnabled: boolean; feeds: { active: boolean }[] };

/** Only name the source when one active RSS publisher is unambiguous. */
export function activePublicationName(sources: PublicationSource[]): string | null {
  const active = sources.filter(source => (!source.state || source.state === 'ACTIVE') && source.rssEnabled && source.feeds.some(feed => feed.active));
  return active.length === 1 && active[0]?.name?.trim() ? active[0].name.trim() : null;
}
