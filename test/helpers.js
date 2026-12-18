import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';

/**
 * Runs `fn` with a fresh temporary directory and always removes it afterwards.
 * @template T
 * @param {(dir: string) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'streamline-test-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A Writable that collects everything written to it. `text()` returns it as a UTF-8 string. */
export function captureStream() {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      callback();
    },
  });
  return { stream, text: () => Buffer.concat(chunks).toString('utf8') };
}

/**
 * Splits text into byte chunks of `size`. Chunks may cut multi-byte characters in half on
 * purpose: that is exactly what real file streams do.
 * @param {string} text
 * @param {number} [size]
 * @returns {Buffer[]}
 */
export function chunkBytes(text, size = Number.POSITIVE_INFINITY) {
  const bytes = Buffer.from(text, 'utf8');
  if (size >= bytes.length) return [bytes];
  const chunks = [];
  for (let i = 0; i < bytes.length; i += size) chunks.push(bytes.subarray(i, i + size));
  return chunks;
}
