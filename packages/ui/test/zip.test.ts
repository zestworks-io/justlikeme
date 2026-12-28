import { expect, it } from 'vitest';
import { zip } from '../src/zip';

const read = (b: Blob) => new Promise<DataView>((resolve) => {
  const r = new FileReader();
  r.onload = () => resolve(new DataView(r.result as ArrayBuffer));
  r.readAsArrayBuffer(b);
});

it('makes a .zip whose index leads to every file, with the right checksum', async () => {
  const files = [{ name: 'release.md', text: '123456789' }, { name: 'design.md', text: '# Diseño ルール\n' }];
  const v = await read(zip(files));
  const text = (at: number, n: number) => new TextDecoder().decode(new Uint8Array(v.buffer.slice(at, at + n)));
  const end = v.byteLength - 22;
  expect(v.getUint32(end, true)).toBe(0x06054b50);
  expect(v.getUint16(end + 10, true)).toBe(2);
  let at = v.getUint32(end + 16, true);
  expect(at + v.getUint32(end + 12, true)).toBe(end);
  const found = files.map(() => {
    expect(v.getUint32(at, true)).toBe(0x02014b50);
    const name = v.getUint16(at + 28, true);
    const file = v.getUint32(at + 42, true);
    expect(v.getUint32(file, true)).toBe(0x04034b50);
    const f = { name: text(at + 46, name), text: text(file + 30 + name, v.getUint32(at + 24, true)) };
    at += 46 + name;
    return f;
  });
  expect(found).toEqual(files);
  expect(v.getUint32(14, true)).toBe(0xcbf43926); // the published CRC-32 of "123456789"
});
