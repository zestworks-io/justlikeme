/** Redaction applied before any text reaches a model, and again on model output before it is stored. */

/** Words that name a type, a placeholder or a value no one keeps secret: `password: string`, `token = null`. */
const NOT_A_VALUE = /^(?:string|number|boolean|bool|any|unknown|never|void|object|null|nil|none|undefined|true|false|str|int|required|optional|empty|redacted|hidden|placeholder|secret|password|token)$/i;
/** Keys whose value is a secret even when it is only letters (`password: correcthorse`). */
const STRONG_KEY = String.raw`\b(?:[A-Za-z0-9]+[_-])*(?:password|passwd|pwd|pass|secret|token|api[_-]?key|apikey|credentials?)`;

/** Words a few words before an IPv4 address that say it is one (not a four-part version: "bump to 1.2.3.4"). */
const ADDRESS_BEFORE = /(?:\b(?:hosts?|hostname|servers?|ip|ips|ipv4|addr|address(?:es)?|connect\w*|ssh|scp|sftp|rsync|curl|wget|ping|telnet|nc|dns|gateway|proxy|endpoint)\b|\bhttps?:\/\/|@)(?:\S*\s+){0,3}\S*$/i;
/** 10.x, 192.168.x, 172.16-31.x: private ranges, an address whatever the words around it. */
const privateIpv4 = (o: number[]) => o[0] === 10 || (o[0] === 192 && o[1] === 168) || (o[0] === 172 && o[1]! >= 16 && o[1]! <= 31);

/**
 * An IPv4 address with sane octets; not loopback, unspecified or a netmask, and not a version ("v1.2.3.4"). Four
 * numbers alone are as often a version ("build 8.1.0.15", "Python 3.11.4.2"), so only one the context calls an address
 * counts: a `:port` or `/cidr` after it, an address word, URL or `@` a few words before it, or a private range.
 */
function ipv4(m: string, at: number, all: string): boolean {
  const o = m.split('.').map(Number);
  if (o.some((x) => x > 255) || o[0] === 0 || o[0] === 127 || o[0] === 255) return false;
  const before = all.slice(Math.max(0, at - 40), at);
  if (/(?:\bv|version|ver\.?)\s*$/i.test(before)) return false;
  if (/^(?::\d{1,5}\b|\/\d{1,2}\b)/.test(all.slice(at + m.length))) return true;
  return privateIpv4(o) || ADDRESS_BEFORE.test(before);
}

/** An IPv6 address: 8 groups, or one `::` with at least 3 groups (not ::1, fe80::1, a C++ or Rust path). */
function ipv6(m: string): boolean {
  const parts = m.split('::');
  if (parts.length > 2) return false;
  const groups = m.split(':').filter(Boolean);
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return false;
  return parts.length === 1 ? groups.length === 8 : groups.length >= 3 && groups.length <= 7;
}

/** An international number: 8 to 15 digits in all (E.164). */
const phoneDigits = (m: string) => {
  const n = m.replace(/\D/g, '').length;
  return n >= 8 && n <= 15;
};

/**
 * A bare value after a strong key that looks like a secret, not prose ("secret: retrieved from keychain"): one with a
 * digit, mixed case or a symbol; or plain lowercase that stands alone (nothing but punctuation or the line's end after
 * it), or a run of 16+ letters ("password: correcthorsebattery for staging"), longer than a word of prose.
 */
function bareSecret(m: string, at: number, all: string): boolean {
  if (NOT_A_VALUE.test(m)) return false;
  if (/[^\p{L}]/u.test(m) || (/\p{Ll}/u.test(m) && /\p{Lu}/u.test(m.slice(1)))) return true;
  if (m.length >= 16) return true;
  return !/^[ \t]+\p{L}/u.test(all.slice(at + m.length));
}

/** The value of a cryptographic key, not the file that holds it (`~/.ssh/id_ed25519`, `certs/a.pem`) or code that makes it (`config.keys2.main`, `x25519_new_key`). */
const keyValue = (m: string) =>
  !/^(?:~|\.{0,2}\/[\w.-]+\/)|\.[A-Za-z][A-Za-z0-9]{1,4}$|::|[&[\]]|^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$|^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(m);

/** Names of algorithms and encodings, which have letters and digits as a password does ("the password is sha256-hashed"). */
const ALGORITHM = /^(?:sha|md\d|bcrypt|argon|scrypt|pbkdf|hmac|aes|rsa|ed25519|x25519|base\d|utf|ascii|latin|oauth|oidc|jwt|totp|hotp|2fa|mfa|pkcs|x509|ntlm|crc)/i;
/** A word after a password flag or "the password is" that reads as a password: letters with a digit, and no path, call or algorithm. */
const proseSecret = (m: string) => /\d/.test(m) && /[A-Za-z]/.test(m) && !ALGORITHM.test(m) && !/[/\\()[\]{}<>=]|\.\w|^\d+(?:-|[a-z]+$)/i.test(m);

/** An 11-digit number is a Chinese mobile only beside a word that says so: byte counts and ids look the same. */
const mobileCn = (_: string, at: number, all: string) => /手机|电话|電話|号码|联系|短信|微信|phone|mobile|\btel\b|\bsms\b|whatsapp|wechat/i.test(all.slice(Math.max(0, at - 24), at));

// Every pattern takes time linear in the text (test/redact-more.test.ts), as this runs over whole transcripts and
// pasted logs: a repeat that can start at many places is bounded, and stops where the next one starts.
type Pattern = [kind: string, re: RegExp, valid?: (match: string, at: number, all: string) => boolean];

const PATTERNS: Pattern[] = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:(?!-----BEGIN )[\s\S])*?-----END [A-Z ]*PRIVATE KEY-----/g],
  ['anthropic', /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ['openai', /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}/g],
  ['github', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g],
  ['aws', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['google', /\bAIza[0-9A-Za-z_-]{30,}/g],
  // GitLab, DigitalOcean, Shopify and Supabase
  ['token', /\b(?:gl(?:pat|ptt|dt|rt|cbt|ft|soat)-[A-Za-z0-9_-]{16,}|do[opr]_v1_[a-f0-9]{40,}|shp(?:at|ca|pa|ss)_[A-Fa-f0-9]{24,}|sbp_[A-Za-z0-9]{24,})/g],
  ['slack-webhook', /\bhttps:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9_/-]+/g],
  ['slack', /\bxox[abposr]-[A-Za-z0-9-]{10,}/g],
  // The password in scheme://user:password@host (only the password is replaced), which may hold an @ itself.
  ['url-password', /(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:)[^\s@/]+(?:@[^\s@/"'\x60<>,;)]+)*(?=@)/gi],
  // `DB_PASSWORD=…`, `api_key: "…"`, `client_secret=…`: only the value, and it must look like a literal (letters and digits), not a type, variable or template.
  ['assignment', /(?<=\b(?:[A-Za-z0-9]+[_-])*(?:password|passwd|secret|token|api[_-]?key|apikey)["']?\s{0,20}[=:]\s{0,20}["']?)(?![$<{%])(?=[^\s"'\x60,;]{0,200}\d)(?=[^\s"'\x60,;]{0,200}[A-Za-z])[^\s"'\x60,;()]{8,}/gi],
  // `AWS_SECRET_ACCESS_KEY=…`, `SECRET_KEY_BASE`, `private_key`: the same, but not the path of a key file.
  ['key', /(?<=\b(?:[A-Za-z0-9]+[_-])*(?:secret|private|access|signing|encryption)[_-]?(?:access[_-]?)?key(?:[_-]?base)?["']?\s{0,20}[=:]\s{0,20}["']?)(?![$<{%])(?=[^\s"'\x60,;]{0,200}\d)(?=[^\s"'\x60,;]{0,200}[A-Za-z])[^\s"'\x60,;()]{20,}/gi, keyValue],
  // With a strong key the value needs no digit: quoted (6+ characters), or bare (8+, not a path, call or property).
  ['assignment', new RegExp(String.raw`(?<=${STRONG_KEY}["']?\s{0,20}[=:]\s{0,20}["'])(?![$<{%])[^\s"'\x60]{6,}(?=["'])`, 'gi'), (m) => !NOT_A_VALUE.test(m)],
  ['assignment', new RegExp(String.raw`(?<=${STRONG_KEY}["']?\s{0,20}[=:]\s{0,20})(?![$<{%~/.])[^\s"'\x60,;()./]{8,200}(?=$|[\s"'\x60,;)])`, 'gi'), bareSecret],
  // `mysql --password hunter2` (with = it is an assignment), `the password is hunter2`, `密码是 hunter2`
  ['password', /(?<=(?:^|\s)--(?:[a-z0-9]+-)?(?:password|passwd|pass|pwd|secret|token|api-?key)\s["']?)(?![-$<{%~/.])[^\s"'\x60,;]{6,200}/gi, proseSecret],
  ['password', /(?<=\b(?:password|passwd|passcode|passphrase)\s(?:is|was)\s{1,3}["'\x60]?)(?![-$<{%~/.])[^\s"'\x60,;]{6,200}/gi, proseSecret],
  ['password', /(?<=(?:密码|口令|密碼)\s{0,3}(?:是|为|為|：|:)\s{0,3}["'“\x60]?)(?![-$<{%~/.])[\x21-\x7E]{6,200}/g, proseSecret],
  ['basic-auth', /(?<=\bAuthorization["']?\s{0,20}[=:]\s{0,20}["']?Basic\s{1,20})[A-Za-z0-9+/_-]{6,}={0,2}/gi],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,2000}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ['bearer', /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/g],
  ['email', /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,63}\b/g],
  ['phone', /(?<![\w.])\+\d{10,15}\b/g],
  ['phone', /(?<![\w.])\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g],
  // +44 20 7946 0958, +86 138-0013-8000, +49 (30) 1234567
  ['phone', /(?<![\w.+])\+\d{1,3}(?:[ .-]?\(?\d{1,4}\)?){2,5}(?![\w.])/g, phoneDigits],
  ['phone', /(?<![\w.+-])1[3-9]\d(?:\d{8}|-\d{4}-\d{4}| \d{4} \d{4})(?![\w-]|\.\d)/g, mobileCn],
  ['ip', /(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/g, ipv4],
  ['ip', /(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])/gi, ipv6],
];

/** What a text must hold for a kind to be in it at all: these patterns look around every character, so most texts skip them. */
const NEEDS: Record<string, RegExp> = {
  'private-key': /PRIVATE KEY/,
  'url-password': /:\/\//,
  assignment: /pass|pwd|secret|token|api[_-]?key|credential/i,
  key: /(?:secret|private|access|signing|encryption)[_-]?(?:access[_-]?)?key(?:[_-]?base)?["']?\s{0,20}[=:]/i,
  password: /\s--[a-z0-9-]*(?:pass|pwd|secret|token|key)|\b(?:password|passwd|passcode|passphrase)\s(?:is|was)\s|密码|密碼|口令/i,
  'basic-auth': /authorization/i,
  email: /@/,
};

const TOKEN = /[A-Za-z0-9_+=-]{32,}/g;

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const c of counts.values()) {
    const p = c / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Words that make a 40- or 64-character hex run read as a git object id or a digest. */
const GIT_WORDS = /commit|sha|hash|rev|digest|checksum/i;
/** Words beside a 0x value of 32 bytes that is public: a transaction, a block, an event's topic. */
const CHAIN_WORDS = /\btxn?s?\b|transaction|block|topic|bytes32|root|keccak/i;

function looksRandom(tok: string, near = ''): boolean {
  // 0x and 32 bytes is what an Ethereum private key looks like; an address (20 bytes) is public.
  if (/^0x[0-9a-f]{64}$/i.test(tok)) return !CHAIN_WORDS.test(near) && looksRandom(tok.slice(2), near);
  if (/^[0-9a-f]+$/i.test(tok)) {
    // Git SHA-1/SHA-256 ids are everywhere in logs, but only with a word saying so; any other all-hex run of 32+ chars is treated as a key.
    if ((tok.length === 40 || tok.length === 64) && GIT_WORDS.test(near)) return false;
    return /[0-9]/.test(tok) && /[a-f]/i.test(tok) && entropy(tok) >= 3.0;
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tok)) return false; // UUID
  if (!/[0-9]/.test(tok) || !/[A-Za-z]/.test(tok)) return false;
  if (!/[a-z]/.test(tok) || !/[A-Z]/.test(tok)) return false;
  // Identifiers (CamelCase words) switch character class rarely; random tokens switch constantly.
  let switches = 0;
  const cls = (c: string) => (/[a-z]/.test(c) ? 0 : /[A-Z]/.test(c) ? 1 : /[0-9]/.test(c) ? 2 : 3);
  for (let i = 1; i < tok.length; i++) if (cls(tok[i]) !== cls(tok[i - 1])) switches++;
  if (switches / tok.length < 0.3) return false;
  return entropy(tok) >= 4.0;
}

function scan(text: string, extra: RegExp[]): { text: string; found: { kind: string; match: string }[] } {
  const found: { kind: string; match: string }[] = [];
  let out = text;
  for (const [kind, re, valid] of PATTERNS) {
    if (NEEDS[kind] && !NEEDS[kind].test(text)) continue;
    out = out.replace(re, (m: string, ...rest: unknown[]) => {
      const at = rest.find((x) => typeof x === 'number') as number;
      if (valid && !valid(m, at, rest.find((x) => typeof x === 'string') as string)) return m;
      found.push({ kind, match: m });
      return `[REDACTED:${kind}]`;
    });
  }
  for (const re of extra) {
    const g = re.global ? re : new RegExp(re.source, re.flags + 'g');
    out = out.replace(g, (m) => {
      found.push({ kind: 'custom', match: m });
      return '[REDACTED:custom]';
    });
  }
  out = out.replace(TOKEN, (tok, at: number, all: string) => {
    if (!looksRandom(tok, all.slice(Math.max(0, at - 30), at + tok.length + 30))) return tok;
    found.push({ kind: 'entropy', match: tok });
    return '[REDACTED:entropy]';
  });
  return { text: out, found };
}

export function redact(text: string, extra: RegExp[] = []): { text: string; hits: number } {
  const r = scan(text, extra);
  return { text: r.text, hits: r.found.length };
}

/**
 * Whether model output holds a secret (the caller then drops it). IP addresses are personal data, not secrets: they are
 * redacted from prompts and stored text, but a rule that names one is not dropped for it.
 */
export function containsSecret(text: string): boolean {
  return scan(text, []).found.some((f) => f.kind !== 'ip');
}
