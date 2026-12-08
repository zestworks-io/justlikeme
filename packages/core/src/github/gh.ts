import { exec, type ExecFn } from '../exec.js';

export class GhAuthError extends Error {
  constructor(message = 'GitHub CLI is not logged in. Run: gh auth login') {
    super(message);
    this.name = 'GhAuthError';
  }
}

/** A failed `gh api` call carrying the HTTP status parsed from stderr. */
export class GhHttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GhHttpError';
  }
}

export interface Gh {
  run(args: string[], input?: string, o?: { timeoutMs?: number }): Promise<string>;
  json<T>(args: string[]): Promise<T>;
  graphql<T>(query: string, vars: Record<string, unknown>): Promise<T>;
  api<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T>;
}

const AUTH_HINT = /gh auth login|not logged|authentication|HTTP 401/i;
const HTTP_STATUS = /\(HTTP (\d{3})\)|HTTP (\d{3})\b/;

/** Builds a `gh` client. With no argument it uses the process-wide exec (so `setExec` test seams still apply). */
export function createGh(execFn?: ExecFn): Gh {
  const run = async (args: string[], input?: string, o: { timeoutMs?: number } = {}): Promise<string> => {
    const r = await (execFn ?? exec)('gh', args, { timeoutMs: o.timeoutMs ?? 60_000, input });
    if (r.code !== 0) {
      if (AUTH_HINT.test(r.stderr)) throw new GhAuthError();
      const m = HTTP_STATUS.exec(r.stderr);
      const msg = `gh ${args.slice(0, 2).join(' ')} failed: ${r.stderr.trim()}`;
      if (m) throw new GhHttpError(Number(m[1] ?? m[2]), msg);
      throw new Error(msg);
    }
    return r.stdout;
  };
  const parse = <T>(out: string): T => (out.trim() ? (JSON.parse(out) as T) : (undefined as T));
  return {
    run,
    json: async <T>(args: string[]) => parse<T>(await run(args)),
    graphql: async <T>(query: string, vars: Record<string, unknown>) => {
      const args = ['api', 'graphql', '-f', `query=${query}`];
      for (const [k, v] of Object.entries(vars)) {
        // -F types numbers/booleans; strings use -f so a leading "@" is never read as a file.
        if (typeof v === 'number' || typeof v === 'boolean') args.push('-F', `${k}=${v}`);
        else args.push('-f', `${k}=${String(v)}`);
      }
      const res = parse<{ data: T; errors?: { message: string }[] }>(await run(args));
      if (res?.errors?.length) throw new Error(`gh graphql failed: ${res.errors.map((e) => e.message).join('; ')}`);
      return res.data;
    },
    api: async <T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) => {
      const args = ['api', '-X', method, path];
      if (body !== undefined) args.push('--input', '-');
      return parse<T>(await run(args, body === undefined ? undefined : JSON.stringify(body)));
    },
  };
}
