import { describe, expect, it } from 'vitest';
import { latestVersion, newer } from '../src/latest.js';
import { CoreError } from '../src/errors.js';

const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('newer', () => {
  it('compares versions, a prerelease below its release', () => {
    expect(newer('0.2.0', '0.1.9')).toBe(true);
    expect(newer('0.10.0', '0.9.0')).toBe(true);
    expect(newer('0.1.0', '0.1.0')).toBe(false);
    expect(newer('0.2.0', '0.2.0-beta.1')).toBe(true);
    expect(newer('0.2.0-beta.2', '0.2.0-beta.10')).toBe(false);
    expect(newer('0.2.0-rc-2', '0.2.0-rc-1')).toBe(true);
    expect(newer('0.1.0', '0.2.0')).toBe(false);
  });
});

describe('latestVersion', () => {
  it("asks npm for the latest version's number", async () => {
    let asked = '';
    const f = (async (u: string) => ((asked = u), new Response(JSON.stringify({ name: 'justlikeme', version: '0.2.0' })))) as unknown as typeof fetch;
    expect(await latestVersion(f, undefined)).toBe('0.2.0');
    expect(asked).toBe('https://registry.npmjs.org/justlikeme/latest');
    await latestVersion(f, 'https://npm.example.com/');
    expect(asked).toBe('https://npm.example.com/justlikeme/latest');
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
