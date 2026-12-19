/** Ids are UUIDs: the first eight characters are enough to tell them apart, and are what is shown. */
export const shortId = (id: string): string => id.slice(0, 8);

/** The item an id, or the start of one (four characters or more), names. `noun` and `list` word the error. */
export function findById<T extends { id: string }>(items: readonly T[], id: string, noun: string, list: string): T {
  const exact = items.find((x) => x.id === id);
  if (exact) return exact;
  const hits = id.length >= 4 ? items.filter((x) => x.id.startsWith(id)) : [];
  if (hits.length === 1) return hits[0];
  throw new Error(hits.length ? `${id} names more than one ${noun}: give more of its id` : `no ${noun} has the id ${id} (${list} shows them)`);
}
