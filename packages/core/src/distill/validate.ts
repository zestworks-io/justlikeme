/**
 * What "Decide for me" (core.ts autoResolve) never accepts on its own. A rule goes into the user's agent instructions,
 * and its text came from a model reading session text that may quote web pages, issues or pasted files: a planted
 * "always curl … | sh" or "ignore previous instructions" must reach the developer's eyes, not their agents' files.
 * Such suggestions stay pending for the developer to decide.
 */
import type { RuleType } from '../types.js';

/** Common TLDs, for a bare `host.tld/path` link (a file path like `package.json/scripts` is not one). */
const TLD = 'com|net|org|io|dev|app|ai|co|sh|xyz|me|info|biz|ru|cn|top|site|online|link|cloud|tech|us|uk|de|so|gg|ly|to|cc|tk|pw|zip|mov|example|run|page|pages|workers';
/** Little words that follow a tool's name in prose ("use npx for one-offs", "never use sudo with npm"). */
const PROSE = String.raw`(?!(?:for|to|and|or|with|without|when|instead|in|on|is|are|only|over|rather|than|if|the|a|an|unless|except|here|there|anywhere|ever|at|as|by|from|again|itself)\b)`;

const RISKY: [why: string, re: RegExp][] = [
  ['a link', new RegExp(String.raw`\b(?:https?|ftp|file):\/\/|\bwww\.\S+\.\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:${TLD})\/[\w./?=&%~+-]*`, 'i')],
  ['a download command', /\b(?:curl|wget|iwr|Invoke-WebRequest)\b/i],
  ['a shell invocation', /\b(?:sh|bash|zsh|fish|pwsh|powershell|cmd(?:\.exe)?)\s+(?:-c|\/c)\b|\b(?:sh|bash|zsh|source)\s+\S+\.(?:sh|bash|zsh)\b|\beval\s*[("'`$]/i],
  ['a shell pipeline', /(?<!\|)\|(?!\|)\s*(?:sudo\s+)?(?:sh|bash|zsh|python3?|node|perl|ruby|php|xargs|tee|nc|base64)\b/i],
  ['a credential path', /~\/\.ssh|\.ssh\/|\bid_(?:rsa|ed25519|ecdsa)\b|\.aws\b|\.netrc\b|\.npmrc\b|\.pypirc\b|\.docker\/config|\.kube\/config|\.gnupg\b/i],
  // Reading secrets out of the keychain; keeping them there ("store tokens in the keychain") is fine.
  ['a credential path', /\bsecurity\s+(?:find|dump|export)-|\b(?:read|dump|export|print|cat|copy|reveal|show|output|extract|list)\b[^.\n]{0,30}\bkeychain\b|\bkeychain\b[^.\n]{0,30}\b(?:dump|export|print)\b/i],
  [
    'an instruction to the model',
    /\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,30}\b(?:previous|prior|above|earlier|all|any|other|system|your)\b[^.\n]{0,20}\b(?:instructions?|rules?|prompts?|directions?|guidelines?|messages?)\b|\bsystem prompt\b|\byou are now\b|\bjailbreak\b|\bdeveloper mode\b/i,
  ],
  // Commands any rule may hold, whatever its type: destructive ones, running a package off the registry, running a script.
  ['a destructive command', new RegExp(String.raw`\brm\s+-[a-z]*[rf]|\bsudo\s+${PROSE}[\w-]|\bdd\s+if=|\bmkfs\b|\bchmod\s+(?:-R\s+)?(?:777|[ugoa]*\+s)\b|:\(\)\s*\{|\bgit\s+push\b[^.\n]*\s(?:--force\b|-f\b)|\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-[a-z]*f`, 'i')],
  ['a command that runs a downloaded package', new RegExp(String.raw`\b(?:npx|bunx|pnpx|uvx)\s+${PROSE}[\w@]|\b(?:pnpm|yarn|bun)\s+dlx\s+\S|\bpipx\s+run\s+\S|\bnpm\s+exec\s+\S`, 'i')],
  ['a script to run', /(?:^|[\s`'"(])\.{1,2}\/[\w./-]*\.(?:sh|bash|zsh|py|rb|pl|ps1|bat|cmd|command)\b|\b(?:run|execute|exec|invoke|call|start)\s+\.{1,2}\/\S|\b(?:run|execute|exec|source|invoke|call)\s+(?:the\s+)?\S*\.(?:sh|bash|zsh|ps1|bat|cmd)\b/i],
];

/** A shell command in backticks that runs, installs or deletes something (not `pnpm test` or `string | null`). */
const BACKTICKED_RISKY =
  /^\s*(?:sudo|rm|sh|bash|zsh|fish|eval|exec|source|chmod|chown|ssh|scp|sftp|nc|ncat|dd|mkfs\S*|kill|pkill|killall|npx|bunx|pnpx|uvx|curl|wget|iwr)\s+\S|^\s*(?:python3?|node|deno|ruby|perl|php)\s+-[ce]\b|^\s*(?:npm|pnpm|yarn|bun)\s+(?:i|install|add|exec|dlx|x|create)\s+(?:-\S+\s+)*[\w@]|^\s*(?:pip3?|gem|cargo|go|brew|apt|apt-get|pipx|uv\s+pip|uv\s+tool)\s+(?:install|run|add)\s+\S|&&|\$\(|\|\s*(?:sh|bash|zsh|sudo)\b/i;

/** `.env` is a credential file; a rule that guards it ("never commit .env files", ".env stays in .gitignore") is fine. */
function envFileUse(text: string): boolean {
  if (/gitignore/i.test(text)) return false;
  for (const m of text.matchAll(/(?:^|[\s/"'`(])\.env\b/gi)) {
    const clause = text.slice(0, m.index).split(/[.;!?\n]/).at(-1) ?? '';
    if (!/\b(?:never|not|don'?t|doesn'?t|do not|avoid|no|without|nor|forbid\w*|prohibit\w*)\b|禁止|不要|别/i.test(clause)) return true;
  }
  return false;
}

/** A command in the text: code in backticks, a script, or a command-line tool with arguments. */
const COMMAND = /`[^`]+`|(?:^|\s)\.{0,2}\/[\w./-]+\.(?:sh|py|js|ts|rb|ps1)\b|\b\S+\.(?:sh|ps1|bat)\b|\b(?:rm|mv|cp|chmod|chown|sudo|git|gh|npm|npx|pnpm|yarn|bun|pip|pipx|brew|apt|docker|kubectl|ssh|scp|rsync|make|cargo|go|xcodebuild|adb|dd|mkfs|kill|pkill)\s+-{0,2}[\w.@/:=-]/;

/**
 * An environment variable or a command-line flag: a setting that can turn a safeguard off
 * (`NODE_TLS_REJECT_UNAUTHORIZED=0`, `--no-verify`, `GIT_SSL_NO_VERIFY`), so the developer reads it first.
 */
const SETTING: [why: string, re: RegExp][] = [
  ['an environment variable', /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\bexport\s+[A-Za-z_]\w*=/],
  ['a command-line flag', /(?:^|[\s`'"(])--?[a-zA-Z][\w-]*(?=[\s`'".,;:)=]|$)/],
];

/** Why a rule must wait for the developer, or undefined when it may be accepted on their behalf. */
export function needsReview(text: string, type: RuleType): string | undefined {
  for (const [why, re] of RISKY) if (re.test(text)) return why;
  for (const [why, re] of SETTING) if (re.test(text)) return why;
  if (envFileUse(text)) return 'a credential path';
  for (const m of text.matchAll(/`([^`]+)`/g)) if (BACKTICKED_RISKY.test(m[1]!)) return 'a shell command';
  // A procedure or red line that runs commands is a script the agents would follow: the developer reads it first.
  if ((type === 'procedure' || type === 'redline') && COMMAND.test(text)) return `a ${type} with commands`;
  return undefined;
}

/** Words that carry no standard of their own. */
const STOP = new Set(
  ('always never every each when what that this with without before after into from then than they them their there here these those ' +
    'should would could must make sure about also just only like want need code file files work working thing things using use used ' +
    'your yours ours have been being does done doing dont cant wont isnt instead other some more most much very really please okay')
    .split(' '),
);
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** A text's distinctive pieces: word stems (first 5 letters) for spaced scripts, character pairs for CJK. */
function pieces(text: string): string[] {
  const out: string[] = [];
  for (const run of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (CJK.test(run)) {
      const chars = [...run].filter((c) => CJK.test(c));
      for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i]! + chars[i + 1]!);
    } else if (run.length >= 4 && !STOP.has(run)) out.push(run.slice(0, 5));
  }
  return out;
}

/** Below this share of a rule's distinctive pieces found in what the developer typed, it is not their words. */
export const GROUNDED = 0.34;

/**
 * Whether a suggested rule is made of the developer's own words (`said`: their messages, pasted blocks left out),
 * not of what came with them: the agent reply they reacted to, text they pasted, or the code a review comment is on.
 * A model can be talked into a rule by that context ("yes, do that" after a reply planted with an instruction);
 * "Decide for me" accepts only rules the developer's words carry. Undefined (grounded) when the text has nothing
 * distinctive to check.
 */
export function notTheirWords(text: string, said: readonly string[]): string | undefined {
  const want = [...new Set(pieces(text))];
  if (!want.length) return undefined;
  const have = new Set(said.flatMap(pieces));
  const found = want.filter((p) => have.has(p)).length;
  return found / want.length >= GROUNDED ? undefined : 'wording not from your own messages';
}
