/**
 * Lets the server answer the others while a long file is being made (ADR-0070): the program has
 * one thread, and an Excel file of 100 000 rows stopped everybody for 4 seconds. Call the
 * result often; it gives way at most every `ms`.
 */
export function pauses(ms = 25): () => Promise<void> | undefined {
  let last = performance.now();
  return () => {
    if (performance.now() - last < ms) return undefined;
    return new Promise((resolve) =>
      setImmediate(() => {
        last = performance.now();
        resolve();
      }),
    );
  };
}
