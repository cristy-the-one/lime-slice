/**
 * Bytes through one of the platform's own streams (`CompressionStream`, `DecompressionStream`), in the app and in Node. In
 * pieces, so the page or the server gets its turn between them. Not by way of a `Blob`: Node never lets one go once it was
 * read as a stream, and each autosave kept the whole project, 73 MB a time with 260 parts (found 2026-12-25).
 */
const PIECE = 64 * 1024;

export async function through(bytes: Uint8Array, transform: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  let at = 0;
  const source = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.byteLength) controller.close();
      else controller.enqueue(bytes.subarray(at, (at += PIECE)));
    },
  });
  const out = source.pipeThrough(transform as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(out as ReadableStream<Uint8Array<ArrayBuffer>>).arrayBuffer());
}
