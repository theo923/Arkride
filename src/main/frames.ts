import type { Frame } from './wire.ts';

/**
 * Decodes omp's stdout: one JSON object per `\n`, with protocol v2 `rpc_chunk` reassembly.
 * Splits on the byte, not with `readline`, which also breaks lines at U+2028/U+2029 inside JSON strings.
 */
export class FrameDecoder {
  #onFrame: (frame: Frame) => void;
  #partial: Buffer[] = [];
  #chunk: { id: string; count: number; byteLength: number; parts: Buffer[] } | null = null;

  constructor(onFrame: (frame: Frame) => void) {
    this.#onFrame = onFrame;
  }

  push(data: Buffer) {
    let start = 0;
    for (let end = data.indexOf(10); end !== -1; end = data.indexOf(10, start)) {
      this.#partial.push(data.subarray(start, end));
      const line = this.#partial.length === 1 ? this.#partial[0]! : Buffer.concat(this.#partial);
      this.#partial = [];
      start = end + 1;
      if (line.length > 1) this.#line(line);
    }
    if (start < data.length) this.#partial.push(data.subarray(start));
  }

  #line(line: Buffer) {
    // omp is a local process speaking a versioned protocol, so its frames are trusted to match `Frame`.
    const frame = JSON.parse(line.toString('utf8')) as Frame;
    if (frame.type !== 'rpc_chunk') {
      if (this.#chunk) throw new Error('omp interrupted a chunked frame');
      this.#onFrame(frame);
      return;
    }
    if (frame.index === 0) {
      this.#chunk = { id: frame.chunkId, count: frame.count, byteLength: frame.byteLength, parts: [] };
    }
    const chunk = this.#chunk;
    if (!chunk || chunk.id !== frame.chunkId || chunk.parts.length !== frame.index) {
      throw new Error('omp sent chunks out of order');
    }
    chunk.parts.push(Buffer.from(frame.data, 'base64'));
    if (chunk.parts.length < chunk.count) return;
    this.#chunk = null;
    const body = Buffer.concat(chunk.parts);
    if (body.length !== chunk.byteLength) throw new Error('omp sent a chunked frame of the wrong size');
    this.#onFrame(JSON.parse(body.toString('utf8')) as Frame);
  }
}
