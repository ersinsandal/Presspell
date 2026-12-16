/** Immutable provenance for a new, explicitly requested correction generation. */
export type Correction = { generation: number; ancestorJobId: string; reason: string; actorId: string };
