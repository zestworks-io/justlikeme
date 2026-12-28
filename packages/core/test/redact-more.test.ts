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


describe('redact: more keys and the ways people say a password', () => {
  const hex = (n: number) => '4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318'.slice(0, n);
  const secret: [string, string, string][] = [
    ['an AWS secret with slashes', 'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'wJalr'],
    ['the same as JSON', '"aws_secret_access_key": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"', 'wJalr'],
    ['a Rails secret', `SECRET_KEY_BASE: ${hex(20)}/${hex(30)}`, hex(20)],
    ['a GitLab token', `use ${'glpat'}-xYz12AbC34dEf56GhI78 for CI`, 'glpat'],
    ['a DigitalOcean token', `export T=dop_v1_${hex(64)}`, 'dop_v1'],
    ['a Shopify token', `the shop uses shpat_${hex(32)}`, 'shpat_'],
    ['a Supabase token', `sbp_${hex(40)}`, 'sbp_'],
    ['an Ethereum private key', `deploy with 0x${hex(64)}`, hex(64)],
    ['basic auth', "curl -H 'Authorization: Basic dXNlcjpodW50ZXI='", 'dXNl'],
    ['a password flag', 'mysql -u root --password hunter2x db', 'hunter2x'],
    ['a token flag', 'run deploy --api-key ab12cd34', 'ab12cd34'],
    ['said in English', 'the staging password is Hunter2!, log in with it', 'Hunter2'],
    ['said in Chinese', '测试账号的密码是 abc12345，先登录', 'abc12345'],
    ['said in Chinese with a colon', '密码：Qwer1234', 'Qwer1234'],
    ['a URL password holding an @', 'postgres://app:p@ss1@db.example.com/x', 'ss1'],
    ['a Chinese mobile', '我的手机号是13800138000', '13800138000'],
    ['a Chinese mobile in groups', 'phone 138-0013-8000', '8000'],
  ];
  for (const [name, text, part] of secret)
    it(`redacts ${name}`, () => {
      expect(redact(text).text).not.toContain(part);
      expect(containsSecret(text)).toBe(true);
    });

  it('keeps the host of a URL whose password was taken out', () => {
    expect(redact('postgres://app:p@ss1@db.example.com/x').text).toBe('postgres://app:[REDACTED:url-password]@db.example.com/x');
  });

  const fine = [
    // What is said about passwords, tokens and keys
    'the password is required', 'the password is at least 8 characters long', 'the password is 12-character minimum', 'password is sha256-hashed before saving',
    'the password is base64-encoded', 'The password is bcrypt2 hashed', 'if the password is null or empty, return 400', 'the password is user.password2 in the form',
    'the password is stored in 1Password', 'the password was changed on 2026-12-01', 'the password is 8-20 characters', 'password is utf8mb4 text', 'the password is in .env.local2',
    'the passphrase is checked by verify2(input)', 'the password is <PASSWORD1>', 'the password is $DB_PASS1', 'the password is 20 chars',
    'use --password to pass it', 'the --token option is deprecated', 'run with --password --verbose2', 'pass --token $TOKEN1 instead', 'read it with --password-file /run/secrets/db1', '--token ~/.config/token1', '--api-key <key1>',
    '密码是必填的', '密码：至少8位，包含大写字母', '密码是 sha256 加密的', '密码为空时提示错误', '密码：不能超过20个字符', '密码是 user.password2',
    // Keys that are not secrets
    'private_key: ~/.ssh/id_ed25519', 'ssh_private_key=/etc/ssl/private/server1_key', 'signing_key: certs/release-2026-01.pem', 'privateKey: Uint8ArrayBuffer', 'access_key = readKeyFromVault(1)', 'encryptionKey: string', 'private_key = EphemeralPrivateKey::generate(&X25519, &rng)', 'signing_key: process.env.SIGNING_KEY_2026', 'generate_private_key: x25519_generate_private_key',
    'primary_key=user_id_2', 'foreign_key: orders_customer_id_1', 'accessKey="s"', 'React key={item.id2}',
    // Hex that is public
    `the tx 0x${hex(64)} failed`, `transaction hash 0x${hex(64)}`, 'send it to 0x52908400098527886E0F7030069857D2E4169EE7', 'color 0xff00ff and mask 0xdeadbeef',
    // 11 digits that are no phone
    'the file has 15032385536 bytes', 'order 13912345678 failed', 'took 18234567890 ns', 'id=17512345678', '共 13800138000 字节', 'offset 13900000000 to 14000000000',
    // Words the new patterns start with
    'Basic understanding of Kubernetes1 needed', 'Authorization: Basic', 'glob pattern glpat', 'docs at https://example.com:8080/a@b', 'git clone git@github.com2/x', 'see https://example.com/@scope/pkg1',
  ];
  for (const text of fine)
    it(`leaves "${text.slice(0, 60)}" alone`, () => {
      expect(redact(text).text).toBe(text);
      expect(containsSecret(text)).toBe(false);
    });
});

describe('redact: time grows with the text, not with its square', () => {
  // Without bounds these took seconds, and sixteen times as long for four times the text; now tens of milliseconds.
  const pumps: [string, string][] = [
    ['spaces', ' '], ['blank lines', '\n'], ['a key and spaces', `password${' '.repeat(500)}`], ['keys in a row', 'password=password:'], ['key starts', '-----BEGIN PRIVATE KEY-----'],
    ['dotted words', 'a.'],
  ];
  for (const [name, unit] of pumps)
    it(name, () => {
      const text = `password: ${unit.repeat(Math.ceil(100_000 / unit.length))}`;
      const t = performance.now();
      redact(text);
      expect(performance.now() - t).toBeLessThan(1500);
    });
});
