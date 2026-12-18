/**
 * Text an agent wrote that reached JustLikeMe as if the user had: a review an agent posted on GitHub with the user's
 * own login (`/code-review --comment`, "resolve the review" runs), or an AI review pasted into a prompt without a paste
 * marker. None of it is the user's words, so with config `agentWritten.skip` it is never stored or learned from.
 *
 * Three signals: a GitHub App posted the comment for the user (`performed_via_github_app`); a line of the text starts
 * with one of the user's markers (`🤖`, `Generated with`, …); or a local agent session ran the command that posted it.
 */

/** Markers prefilled in Settings: the openings and footers agents put on what they post. */
export const DEFAULT_MARKERS: readonly string[] = ['🤖', 'Generated with', 'Co-Authored-By:'];

/** What may come before a marker at the start of a line: spacing, a quote, list or heading mark, emphasis. */
const LEAD = /^[\s>*_#-]*/;

/** Whether a line of `text` starts with one of `markers` (case aside). */
export function hasMarker(text: string, markers: readonly string[]): boolean {
  const ms = markers.map((m) => m.trim().toLowerCase()).filter(Boolean);
  if (!ms.length) return false;
  return text.split('\n').some((line) => {
    const l = line.replace(LEAD, '').toLowerCase();
    return ms.some((m) => l.startsWith(m));
  });
}

/**
 * Text compared letters and digits only, lowercased: a body quoted in a shell command (`don'\''t`, `\"`) or passed
 * through a tool's JSON still reads the same as the comment GitHub stores.
 */
export const postKey = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** A comment shorter than this (in letters and digits) is too short to match a command safely ("fixed", "lgtm"). */
const MIN_PROBE = 16;
/** How much of a comment's start is looked for in the commands. */
const PROBE = 160;

/** The rest of a command: to the end of its line, a backslash continuing it onto the next. */
const REST = String.raw`(?:[^\n\\]|\\[\s\S])*`;
/**
 * A shell command that posts to a pull request or issue through the GitHub CLI: `gh` where a command starts (a line,
 * or after `;`, `&&`, `|`, `(`, `$(`, env assignments aside), never text that only mentions it, such as a heredoc
 * writing a file. `gh api` counts only when it sends fields to comments, reviews or replies, or runs a GraphQL mutation.
 */
const GH_POST = new RegExp(
  String.raw`(?:^|[;&|(]|\$\()[ \t]*(?:\w+=\S*[ \t]+)*gh[ \t]+(?:pr[ \t]+(?:comment|review)\b|issue[ \t]+comment\b|api\b` +
    // gh api: to comments, reviews or replies, or a GraphQL mutation (its query may start on the next line)…
    String.raw`(?=${REST}(?:\/comments|\/reviews|\/replies)|[ \t]+graphql\b[\s\S]{0,400}?\bmutation\b)` +
    // …sending fields.
    String.raw`(?=${REST}[ \t](?:-f|-F|--field|--raw-field|--input)\b))`,
  'm',
);
/** An agent tool (an MCP server's) that writes to GitHub: its name names GitHub, a writing verb, and a comment or review. */
const GH_TOOL = /github/i;
const GH_TOOL_WRITE = /add|create|submit|reply|post|write|update|resolve/i;
const GH_TOOL_ACTION = /comment|review|reply/i;
/** Most of a post kept: a longer one (a heredoc with a whole review) is still found by its start. */
export const MAX_POST = 20_000;

/** Every string inside a tool's input: what it posted, whatever field it is in. */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out);
  return out;
}

/** A tool input's strings joined, so a command given as an argument list (`["bash", "-lc", "gh …"]`) reads as one. */
export const inputText = (input: unknown): string => strings(input).join('\n');

/** A heredoc's body (`<<EOF` … `EOF`): data the command is given, not commands, so a file it writes is not a post. */
const HEREDOC = /<<-?[ \t]*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g;
const withoutHeredocs = (command: string) => command.replace(HEREDOC, (m) => m.slice(0, m.indexOf('\n')));

/**
 * The text of an agent's tool call when it posts to GitHub, else undefined. `command` is a shell command line;
 * `tool` and `input` an MCP tool's name and arguments.
 */
export function githubPost(call: { command?: string; tool?: string; input?: unknown }): string | undefined {
  // The whole command is kept: a heredoc may be the body it posts (`--body-file - <<EOF`).
  if (call.command && GH_POST.test(withoutHeredocs(call.command))) return call.command.slice(0, MAX_POST);
  if (call.tool && GH_TOOL.test(call.tool) && GH_TOOL_WRITE.test(call.tool) && GH_TOOL_ACTION.test(call.tool)) return inputText(call.input).slice(0, MAX_POST) || undefined;
  return undefined;
}

/**
 * A post's command with the files it sends added (`--body-file x.md`, `--input x.json`): the text of each file in
 * `written` (path → what the agent wrote there) the command names. A JSON file adds its strings, as GitHub reads them.
 */
export function withFiles(post: string, written: ReadonlyMap<string, string>): string {
  const sent: string[] = [];
  for (const [path, text] of written) {
    if (!post.includes(path)) continue;
    let body = text;
    try {
      body = inputText(JSON.parse(text));
    } catch {
      /* not JSON: as written */
    }
    sent.push(body);
  }
  return sent.length ? [post, ...sent].join('\n').slice(0, MAX_POST) : post;
}

/** Whether a comment's body is in one of `posts` (postKey'd command texts): an agent here posted it. */
export function postedByAgent(body: string, posts: readonly string[]): boolean {
  const key = postKey(body);
  if (key.length < MIN_PROBE) return false;
  const probe = key.slice(0, PROBE);
  return posts.some((p) => p.includes(probe));
}
