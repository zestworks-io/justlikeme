/**
 * Several text files as one .zip, for a browser download: a page can't reliably save several files at once (browsers ask
 * or drop some), and one download never replaces a file. Stored, not compressed: the files are small.
 */
const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc32 = (bytes: Uint8Array) => ~bytes.reduce((c, b) => CRC[(c ^ b) & 0xff] ^ (c >>> 8), ~0) >>> 0;

/** Little-endian numbers, each [value, bytes]. */
function pack(...fields: [value: number, bytes: 2 | 4][]): Uint8Array<ArrayBuffer> {
  const out = new DataView(new ArrayBuffer(fields.reduce((n, [, size]) => n + size, 0)));
  let at = 0;
  for (const [value, size] of fields) {
    if (size === 2) out.setUint16(at, value, true);
    else out.setUint32(at, value, true);
    at += size;
  }
  return new Uint8Array(out.buffer);
}

export function zip(files: readonly { name: string; text: string }[], now = new Date()): Blob {
  const enc = new TextEncoder();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const body: Uint8Array<ArrayBuffer>[] = [];
  const index: Uint8Array<ArrayBuffer>[] = [];
  const size = (parts: Uint8Array[]) => parts.reduce((n, p) => n + p.length, 0);
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = enc.encode(f.text);
    // Version 2.0, UTF-8 names (0x800), stored (0); then the same facts for the file and for the index at the end.
    const facts = pack([20, 2], [0x800, 2], [0, 2], [time, 2], [date, 2], [crc32(data), 4], [data.length, 4], [data.length, 4], [name.length, 2], [0, 2]);
    index.push(pack([0x02014b50, 4], [20, 2]), facts, pack([0, 2], [0, 2], [0, 2], [0, 4], [size(body), 4]), name);
    body.push(pack([0x04034b50, 4]), facts, name, data);
  }
  const end = pack([0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [size(index), 4], [size(body), 4], [0, 2]);
  return new Blob([...body, ...index, end], { type: 'application/zip' });
}
