import { describe, expect, it } from 'vitest';
import { REGISTRY_LATEST, latestVersion } from '../src/latest.js';
import { CoreError } from '../src/errors.js';

const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('latestVersion', () => {
  it("asks npm for the latest version's number", async () => {
    let asked = '';
    const f = (async (u: string) => ((asked = u), new Response(JSON.stringify({ name: 'justlikeme', version: '0.2.0' })))) as unknown as typeof fetch;
    expect(await latestVersion(f)).toEqual({ version: '0.2.0' });
    expect(asked).toBe(REGISTRY_LATEST);
  });

  it('says why when npm cannot answer, and never passes on something that is not a version', async () => {
    await expect(latestVersion(answer(404, {}))).rejects.toThrow('npm answered 404');
    await expect(latestVersion(answer(200, { version: '<script>' }))).rejects.toBeInstanceOf(CoreError);
    const offline = (async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    }) as unknown as typeof fetch;
    await expect(latestVersion(offline)).rejects.toThrow(/could not reach npm/);
  });
});
