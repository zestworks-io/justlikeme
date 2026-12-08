/**
 * Runs `work` over `items`, at most `limit` at a time, in order of start. Resolves when every started one is done.
 * After one throws, no worker starts another item, and the first error is thrown only once every started item has
 * settled: a caller that cleans up after pool() never does so while work it started is still writing.
 */
export async function pool<T>(items: readonly T[], limit: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  let aborted = false;
  const worker = async () => {
    while (!aborted && next < items.length) {
      const i = next++;
      try {
        await work(items[i], i);
      } catch (e) {
        aborted = true;
        throw e;
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, worker));
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason;
}
