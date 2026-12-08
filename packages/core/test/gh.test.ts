import { describe, it, expect } from 'vitest';
import type { ExecFn } from '../src/exec.js';
import { createGh, GhAuthError, GhHttpError } from '../src/github/gh.js';

const fail = (stderr: string): ExecFn => async () => ({ code: 1, stdout: '', stderr });

describe('createGh', () => {
  it('gh api maps HTTP 422 to GhHttpError(422)', async () => {
    const gh = createGh(fail('gh: Validation Failed (HTTP 422)'));
    const err = (await gh.api('POST', 'repos/a/b/pulls/1/reviews', { body: 'x' }).catch((e: unknown) => e)) as GhHttpError;
    expect(err).toBeInstanceOf(GhHttpError);
    expect(err.status).toBe(422);
    const err2 = (await createGh(fail('HTTP 406: nope')).api('GET', 'x').catch((e: unknown) => e)) as GhHttpError;
    expect(err2.status).toBe(406);
  });

  it('auth failure throws GhAuthError', async () => {
    await expect(createGh(fail('To get started with GitHub CLI, please run:  gh auth login')).run(['x'])).rejects.toBeInstanceOf(GhAuthError);
    await expect(createGh(fail('gh: Bad credentials (HTTP 401)')).api('GET', 'user')).rejects.toBeInstanceOf(GhAuthError);
  });

  it('api sends the JSON body on stdin and parses the response', async () => {
    let seen: { args: string[]; input?: string } | undefined;
    const gh = createGh(async (_c, args, o) => {
      seen = { args, input: o?.input };
      return { code: 0, stdout: '{"id":5}', stderr: '' };
    });
    expect(await gh.api('POST', 'repos/a/b/issues', { title: 't' })).toEqual({ id: 5 });
    expect(seen?.args).toEqual(['api', '-X', 'POST', 'repos/a/b/issues', '--input', '-']);
    expect(seen?.input).toBe('{"title":"t"}');
  });

  it('graphql passes strings with -f and numbers with -F and unwraps data', async () => {
    let args: string[] = [];
    const gh = createGh(async (_c, a) => {
      args = a;
      return { code: 0, stdout: '{"data":{"ok":1}}', stderr: '' };
    });
    expect(await gh.graphql('query{x}', { owner: '@o', number: 3 })).toEqual({ ok: 1 });
    expect(args).toEqual(['api', 'graphql', '-f', 'query=query{x}', '-f', 'owner=@o', '-F', 'number=3']);
  });
});
