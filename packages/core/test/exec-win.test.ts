import { describe, it, expect } from 'vitest';
import { cmdQuote, npmShimScript, winCommand, winResolve, type WinFs } from '../src/exec.js';

/** A fake Windows file system: path (any case) → contents. */
const fakeFs = (files: Record<string, string>): WinFs => {
  const byLower = new Map(Object.entries(files).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    isFile: (p) => byLower.has(p.toLowerCase()),
    read: (p) => {
      const v = byLower.get(p.toLowerCase());
      if (v === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return v;
    },
  };
};

const NPM = 'C:\\Users\\me\\AppData\\Roaming\\npm';
// Lower-case PATHEXT keeps the expected paths readable; Windows file names are case-insensitive either way.
const env = { Path: `C:\\Windows\\system32;${NPM};C:\\Program Files\\nodejs`, PATHEXT: '.com;.exe;.bat;.cmd', ComSpec: 'C:\\Windows\\system32\\cmd.exe' };

// What npm (cmd-shim) writes for `npm i -g @openai/codex`.
const CODEX_SHIM = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*
`;
// The older cmd-shim format.
const OLD_SHIM = `@IF EXIST "%~dp0\\node.exe" (
  "%~dp0\\node.exe"  "%~dp0\\..\\lib\\node_modules\\@google\\gemini-cli\\dist\\index.js" %*
) ELSE (
  @SETLOCAL
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "%~dp0\\..\\lib\\node_modules\\@google\\gemini-cli\\dist\\index.js" %*
)`;

describe('winResolve', () => {
  it('walks PATH (looked up case-insensitively) with PATHEXT, in order', () => {
    const fs = fakeFs({ [`${NPM}\\codex.cmd`]: '', [`${NPM}\\codex.ps1`]: '', 'C:\\Program Files\\nodejs\\node.exe': '' });
    expect(winResolve('codex', env, fs)).toBe(`${NPM}\\codex.cmd`);
    expect(winResolve('node', env, fs)).toBe('C:\\Program Files\\nodejs\\node.exe');
    expect(winResolve('missing', env, fs)).toBeUndefined();
  });
  it('keeps an explicit extension and an explicit directory', () => {
    const fs = fakeFs({ [`${NPM}\\codex.cmd`]: '', 'D:\\tools\\x.exe': '' });
    expect(winResolve('codex.cmd', env, fs)).toBe(`${NPM}\\codex.cmd`);
    expect(winResolve('codex.exe', env, fs)).toBeUndefined();
    expect(winResolve('D:\\tools\\x', env, fs)).toBe('D:\\tools\\x.exe');
  });
  it('prefers an .exe over a .cmd in the same folder, as PATHEXT orders them', () => {
    const fs = fakeFs({ [`${NPM}\\claude.exe`]: '', [`${NPM}\\claude.cmd`]: '' });
    expect(winResolve('claude', env, fs)).toBe(`${NPM}\\claude.exe`);
  });
});

describe('npmShimScript', () => {
  it('finds the script of the current and the older cmd-shim formats', () => {
    expect(npmShimScript(`${NPM}\\codex.cmd`, CODEX_SHIM)).toBe(`${NPM}\\node_modules\\@openai\\codex\\bin\\codex.js`);
    expect(npmShimScript('C:\\n\\bin\\gemini.cmd', OLD_SHIM)).toBe('C:\\n\\lib\\node_modules\\@google\\gemini-cli\\dist\\index.js');
  });
  it('ignores a batch file that is not a node shim', () => {
    expect(npmShimScript('C:\\x\\tool.bat', '@echo off\r\n"%~dp0\\tool.exe" %*')).toBeUndefined();
    expect(npmShimScript('C:\\x\\tool.bat', '@echo off\r\necho hi')).toBeUndefined();
  });
});

describe('winCommand', () => {
  it('runs an npm shim as node <script>, with the arguments untouched', () => {
    const fs = fakeFs({ [`${NPM}\\codex.cmd`]: CODEX_SHIM, [`${NPM}\\node_modules\\@openai\\codex\\bin\\codex.js`]: '', 'C:\\Program Files\\nodejs\\node.exe': '' });
    expect(winCommand('codex', ['exec', 'a "quoted" & arg'], env, fs)).toEqual({
      cmd: 'C:\\Program Files\\nodejs\\node.exe',
      args: [`${NPM}\\node_modules\\@openai\\codex\\bin\\codex.js`, 'exec', 'a "quoted" & arg'],
    });
  });
  it('uses the node.exe next to the shim when there is one', () => {
    const fs = fakeFs({ [`${NPM}\\codex.cmd`]: CODEX_SHIM, [`${NPM}\\node.exe`]: '', [`${NPM}\\node_modules\\@openai\\codex\\bin\\codex.js`]: '' });
    expect(winCommand('codex', [], env, fs).cmd).toBe(`${NPM}\\node.exe`);
  });
  it('spawns an .exe directly by its full path', () => {
    const fs = fakeFs({ 'C:\\Program Files\\nodejs\\node.exe': '' });
    expect(winCommand('node', ['-v'], env, fs)).toEqual({ cmd: 'C:\\Program Files\\nodejs\\node.exe', args: ['-v'] });
  });
  it('leaves an unknown command alone so spawn reports ENOENT', () => {
    expect(winCommand('nope', ['x'], env, fakeFs({}))).toEqual({ cmd: 'nope', args: ['x'] });
  });
  it('runs any other batch file through cmd.exe with every argument escaped', () => {
    const fs = fakeFs({ 'C:\\My Tools\\gh.bat': '@echo off\r\necho %*' });
    const r = winCommand('C:\\My Tools\\gh', ['a b', 'x&calc', '%PATH%'], env, fs);
    expect(r.cmd).toBe('C:\\Windows\\system32\\cmd.exe');
    expect(r.verbatim).toBe(true);
    expect(r.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(r.args[3]).toBe('"C:\\My^ Tools\\gh.bat ^^^"a^^^ b^^^" ^^^"x^^^&calc^^^" ^^^"^^^%PATH^^^%^^^""');
  });
  it('falls back to cmd.exe when the shim script is missing', () => {
    const fs = fakeFs({ [`${NPM}\\codex.cmd`]: CODEX_SHIM });
    expect(winCommand('codex', ['x'], env, fs).cmd).toBe('C:\\Windows\\system32\\cmd.exe');
  });
});

describe('cmdQuote', () => {
  it('quotes for CreateProcess, then caret-escapes every cmd.exe metacharacter', () => {
    expect(cmdQuote('plain', false)).toBe('^"plain^"');
    expect(cmdQuote('a b', false)).toBe('^"a^ b^"');
    expect(cmdQuote('say "hi"', false)).toBe('^"say^ \\^"hi\\^"^"');
    // Backslashes before a quote and at the end are doubled, so the closing quote stays a quote.
    expect(cmdQuote('dir\\', false)).toBe('^"dir\\\\^"');
    expect(cmdQuote('a\\"b', false)).toBe('^"a\\\\\\^"b^"');
    for (const c of '()[]%!^"`<>&|;, *?') expect(cmdQuote(c, false)).toContain(`^${c}`);
  });
  it('escapes twice for a batch file (cmd.exe parses its arguments again)', () => {
    expect(cmdQuote('x&y')).toBe('^^^"x^^^&y^^^"');
  });
  it('refuses a line break, which cmd.exe cannot carry safely', () => {
    expect(() => cmdQuote('a\nb')).toThrow(/line break/);
  });
});
