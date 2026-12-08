import { describe, it, expect } from 'vitest';
import { containsSecret, redact } from '../src/redact.js';

describe('redact: values without digits, hex near git words, addresses, phones', () => {
  const hit: [string, string][] = [
    ['strong key, letters only', 'password: correcthorsebattery'],
    ['strong key, quoted', 'DB_PASS="letmeinplease"'],
    ['pwd key', 'PWD=supersecretvalue'],
    ['credential key', 'credentials = "abcdefghij"'],
    ['token key', 'GITHUB_TOKEN=abcdefghijklmnop'],
    ['40-hex with no git word', 'key 5dc1155702db88a8a71b55035b9b0dd634eb9ba3 here'],
    ['public IPv4', 'ssh into 203.0.113.42 to deploy'],
    ['private IPv4', 'the phone is at 192.168.1.20'],
    ['IPv6', 'host 2001:db8:85a3::8a2e:370:7334 is up'],
    ['full IPv6', 'host 2001:0db8:85a3:0000:0000:8a2e:0370:7334 ok'],
    ['UK phone', 'call +44 20 7946 0958 now'],
    ['CN phone', 'call +86 138-0013-8000 now'],
    ['DE phone', 'call +49 (30) 1234567 now'],
  ];
  // IP addresses are personal data, not secrets: redacted, but model output naming one is not dropped (containsSecret).
  for (const [name, text] of hit)
    it(`redacts ${name}`, () => {
      expect(redact(text).hits).toBeGreaterThan(0);
      expect(containsSecret(text)).toBe(!/IPv/.test(name));
    });

  const clean: [string, string][] = [
    ['types', 'password: string, token: undefined, secret: boolean'],
    ['calls and properties', 'token = getToken() and password: form.password'],
    ['paths', 'PWD=/Users/me/project and pass: ./scripts/run'],
    ['variables', 'password=${DB_PASS} token: $TOKEN'],
    ['short prose', 'pass: the tests first, secret: none'],
    ['git sha', 'cherry-pick commit 5dc1155702db88a8a71b55035b9b0dd634eb9ba3'],
    ['sha256 digest', 'checksum sha256 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'],
    ['versions', 'bump to v1.2.3.4 or version 2.0.1.7, node 22.13.0'],
    ['loopback', 'serve on 127.0.0.1:8080 or 0.0.0.0'],
    ['times', 'at 10:30:45 and 2026-11-20T10:00:00Z'],
    ['C++ and Rust paths', 'std::vector and crate::io::Result and ::1'],
    ['MAC-like', 'aa:bb:cc:dd:ee:ff'],
    ['bad octets', '999.1.1.1'],
    ['short numbers', '+1 2 and score +12'],
  ];
  for (const [name, text] of clean)
    it(`leaves ${name} alone`, () => {
      expect(redact(text).text).toBe(text);
    });
});

describe('redact: four-part versions are not addresses', () => {
  const versions = ['bump to 1.2.3.4', 'android build 8.1.0.15 failed', 'Target build-tools 34.0.0.1 only', 'Pin the .NET version to 1.0.0.0', 'Use Python 3.11.4.2'];
  for (const text of versions)
    it(`leaves "${text}" alone`, () => {
      expect(redact(text).text).toBe(text);
      expect(containsSecret(text)).toBe(false);
    });

  const addresses: [string, string][] = [
    ['with a port', 'the API runs on 203.0.113.42:8080'],
    ['with a CIDR', 'allow 203.0.113.0/24 only'],
    ['after an address word', 'the staging server is 203.0.113.42'],
    ['after ssh and a user', 'ssh deploy@203.0.113.42'],
    ['in a URL', 'open http://203.0.113.42/admin'],
    ['in a private range', 'the phone is at 192.168.1.20, the NAS at 10.0.0.7 and the VM at 172.16.4.2'],
  ];
  for (const [name, text] of addresses)
    it(`redacts an address ${name}`, () => {
      expect(redact(text).text).not.toMatch(/203\.0\.113\.(?:42|0)|192\.168|10\.0\.0\.7|172\.16/);
      expect(containsSecret(text)).toBe(false);
    });
});

describe('redact: prose after a strong key is not a secret', () => {
  for (const text of ['secret: retrieved from keychain', 'Use pass: environment lookups', 'token: refreshed every hour by the daemon'])
    it(`leaves "${text}" alone`, () => expect(redact(text).text).toBe(text));
  for (const text of ['password: correcthorsebatterystaple', 'password: correcthorsebattery for staging', 'password: sunshine', 'secret: Hunter2xyz then more', 'token: abcdefgh!'])
    it(`redacts "${text}"`, () => expect(containsSecret(text)).toBe(true));
});

