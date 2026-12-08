import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { decompress } from 'fzstd';

function parseLine(raw: string): unknown | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined; // malformed or truncated line — skip
  }
}

/**
 * Reads a JSONL file line by line, skipping lines that are not valid JSON (e.g. a line still being written).
 * Files ending in `.zst` are zstd-decompressed first (Codex compresses old rollouts).
 */
export async function* readJsonl(file: string): AsyncIterable<{ line: number; value: unknown }> {
  if (file.endsWith('.zst')) {
    let text: string;
    try {
      text = new TextDecoder().decode(decompress(new Uint8Array(await readFile(file))));
    } catch {
      return; // unreadable archive — treat as empty
    }
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const value = parseLine(lines[i]);
      if (value !== undefined) yield { line: i + 1, value };
    }
    return;
  }
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  let line = 0;
  for await (const raw of rl) {
    line++;
    const value = parseLine(raw);
    if (value !== undefined) yield { line, value };
  }
}

/**
 * Reads a plain JSONL file from byte `start` (the start of a line), with each line's byte offset, so a reader can
 * resume an append-only file where it stopped. Lines are numbered from `firstLine`. A last line with no newline yet
 * (still being written) is parsed like any other, and skipped when it is not valid JSON, as in readJsonl.
 */
export async function* readJsonlFrom(file: string, start = 0, firstLine = 1): AsyncIterable<{ line: number; value: unknown; offset: number }> {
  let line = firstLine - 1;
  let offset = start;
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of createReadStream(file, { start }) as AsyncIterable<Buffer>) {
    const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    let from = 0;
    for (let nl = buf.indexOf(0x0a, from); nl !== -1; nl = buf.indexOf(0x0a, from)) {
      line++;
      const value = parseLine(buf.toString('utf8', from, nl));
      if (value !== undefined) yield { line, value, offset };
      offset += nl + 1 - from;
      from = nl + 1;
    }
    rest = buf.subarray(from);
  }
  if (rest.length) {
    line++;
    const value = parseLine(rest.toString('utf8'));
    if (value !== undefined) yield { line, value, offset };
  }
}
