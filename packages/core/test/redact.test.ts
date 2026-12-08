import { describe, it, expect } from 'vitest';
import { redact, containsSecret } from '../src/redact.js';

const SECRETS: [string, string][] = [
  ['anthropic', 'sk-ant-api03-' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0'],
  ['openai', 'sk-proj-' + 'Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe9Dc8Ba7'],
  ['github', 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'],
  ['github', 'github_pat_' + '11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRS'],
  ['aws', 'AKIA' + 'IOSFODNN7EXAMPLE'],
  ['google', 'AIza' + 'SyD-1234567890abcdefghijklmnopqrstu'],
  ['jwt', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U'],
  ['private-key', '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc\n-----END RSA PRIVATE KEY-----'],
  ['bearer', 'Bearer ' + 'abcdef0123456789abcdef0123456789'],
  ['email', 'someone.name+tag@example.co.uk'],
  ['phone', '+14155552671'],
  ['phone', '(415) 555-2671'],
  ['entropy', 'q8Zr3Kp0Xw7LmN2vB5tY9cH4jF6dS1aE'],
  ['slack-webhook', 'https://hooks.slack.com/services/' + 'T0123ABCD/B0456EFGH/aBcDeFgHiJkLmNoPqRsTuVwX'],
  ['slack', 'xoxb-' + '1234567890-0987654321-AbCdEfGhIjKlMnOpQrStUv'],
  ['slack', 'xoxp-' + '1234567890-0987654321-1122334455-abcdef0123456789'],
  ['entropy (hex)', '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822c'],
  ['url-password', 'postgres://admin:' + 'S3cretPassw0rd@db.internal:5432/app'],
  ['assignment', 'DB_PASSWORD=' + 'hunter2hunter2X'],
  ['assignment', 'api_key: "' + 'k9Lm2Np4Qr6St8Uv"'],
  ['assignment', 'client_secret=' + 'abc123def456ghi'],
];

describe('redact', () => {
  for (const [kind, secret] of SECRETS) {
    it(`redacts ${kind}: ${secret.slice(0, 12)}…`, () => {
      const r = redact(`before ${secret} after`);
      expect(r.text).not.toContain(secret);
      expect(r.text).toMatch(/\[REDACTED:[a-z-]+\]/);
      expect(r.text.startsWith('before ')).toBe(true);
      expect(r.text.endsWith(' after')).toBe(true);
      expect(r.hits).toBeGreaterThan(0);
    });
  }

  it('leaves prose, paths, git hashes, UUIDs and Chinese alone', () => {
    const text = [
      'help me run the e2e in simulator iphone 16',
      '/Users/me/Desktop/zestworks.io/passpilot/apps/web/src/app/page.tsx',
      'commit 5dc1155702db88a8a71b55035b9b0dd634eb9ba3',
      'session 11111111-2222-4333-8444-555555555555',
      '不要删照片，测试完清理测试数据',
      'version 1.0.0+1 build 42',
      'image sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
      'the token: string field and password: string in the form',
      'set max_tokens: 4096 and PWD=/Users/me/proj1 then token = getToken()',
      'see https://github.com/org/repo and http://localhost:3000/a:b',
      'Enter your password and the secret is safe; token budget 2000',
      'password=${DB_PASS} secret: process.env.API_SECRET',
    ].join('\n');
    const r = redact(text);
    expect(r.text).toBe(text);
    expect(r.hits).toBe(0);
  });

  it('leaves long CamelCase identifiers from logs alone', () => {
    const text = 'crash in _NSXPCDistantObjectSimpleMessageSend3 and PBFPosterExtensionReloadDescriptorsOperation';
    expect(redact(text).text).toBe(text);
  });

  it('applies extra patterns', () => {
    expect(redact('ticket ACME-SECRET-42', [/ACME-SECRET-\d+/g]).text).toBe('ticket [REDACTED:custom]');
  });
});

describe('containsSecret', () => {
  for (const [kind, secret] of SECRETS) {
    it(`detects ${kind}`, () => expect(containsSecret(`x ${secret} y`)).toBe(true));
  }
  it('is false for plain text', () => expect(containsSecret('keep release notes concise')).toBe(false));
});

