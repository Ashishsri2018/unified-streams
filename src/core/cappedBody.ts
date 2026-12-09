/**
 * Bounded response-body reader for metadata resolvers.
 * A content-length pre-check alone does not bound allocation: chunked or
 * lying-length bodies must be cut off while streaming.
 */
export async function readBodyCapped(res: Response, maxBytes: number): Promise<string | null> {
  const body = (res as { body?: ReadableStream<Uint8Array> | null }).body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
    } catch {
      return null;
    } finally {
      reader.releaseLock();
    }
    const buf = Buffer.concat(chunks, total);
    return buf.toString('utf-8');
  }
  if (typeof res.text === 'function') {
    const raw = await res.text();
    return raw.length > maxBytes ? null : raw;
  }
  // Test doubles and minimal fetch shims may expose json() only.
  if (typeof res.json === 'function') {
    const raw = JSON.stringify(await res.json());
    return raw.length > maxBytes ? null : raw;
  }
  return null;
}
