import { homedir } from 'node:os';
import type { DomainId, Evidence } from '../types.js';
import type { EvidenceBatch } from './batch.js';
import { redact } from '../redact.js';

/** What was learned already, shown so the model cites it instead of restating it: an accepted rule or a pending suggestion. */
export type KnownRule = { id: string; text: string; kind: 'rule' | 'suggestion' };
/** At most this much of the prompt lists what was learned already; each text is cut to KNOWN_TEXT. */
const KNOWN_CHARS = 8000;
const KNOWN_TEXT = 160;
/** At most this much of the prompt lists what the developer rejected (newest first). */
const REJECTED_CHARS = 4000;

/** The rejected texts that fit, newest first, each cut like a known rule. */
export function rejectedLines(rejected: readonly string[]): string[] {
  const out: string[] = [];
  let size = 0;
  for (const text of rejected) {
    const t = text.replace(/\s+/g, ' ').trim();
    const line = `- ${redact(t.length > KNOWN_TEXT ? `${t.slice(0, KNOWN_TEXT - 1)}…` : t).text}`;
    if (size + line.length > REJECTED_CHARS) break;
    size += line.length + 1;
    out.push(line);
  }
  return out;
}

/** The known rules that fit, keyed R1, R2… (accepted) and S1, S2… (pending). extract.ts maps a `supports` back. */
export function knownKeys(known: readonly KnownRule[]): { lines: string[]; idOf: Map<string, KnownRule> } {
  const lines: string[] = [];
  const idOf = new Map<string, KnownRule>();
  const n = { rule: 0, suggestion: 0 };
  let size = 0;
  for (const k of known) {
    const text = k.text.replace(/\s+/g, ' ').trim();
    const cut = text.length > KNOWN_TEXT ? `${text.slice(0, KNOWN_TEXT - 1)}…` : text;
    const key = `${k.kind === 'rule' ? 'R' : 'S'}${++n[k.kind]}`;
    const line = `${key}: ${redact(cut).text}`;
    if (size + line.length > KNOWN_CHARS) break;
    size += line.length + 1;
    lines.push(line);
    idOf.set(key, k);
  }
  return { lines, idOf };
}

/** A path under the home folder as ~/…, so the user's name and layout stay on this computer. */
export function homeRelative(p: string, home = homedir()): string {
  if (!home || home === '/') return p;
  return p === home ? '~' : p.startsWith(`${home}/`) || p.startsWith(`${home}\\`) ? `~${p.slice(home.length)}` : p;
}

/** A playbook as learning sees it: where a suggestion goes, by what each one covers. */
export type PromptPlaybook = { id: DomainId; title: string; covers: string };

export const CANDIDATES_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['candidates'],
  properties: {
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['domain', 'type', 'scope', 'text', 'evidenceIds'],
        properties: {
          domain: { type: 'string' },
          type: { type: 'string', enum: ['rule', 'procedure', 'environment', 'redline'] },
          scope: { type: 'string' },
          text: { type: 'string' },
          evidenceIds: { type: 'array', items: { type: 'string' } },
          paths: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    supports: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'evidenceIds'],
        properties: { id: { type: 'string' }, evidenceIds: { type: 'array', items: { type: 'string' } } },
      },
    },
  },
} as const;

/**
 * Short keys for the prompt: items are numbered ("1", "2"…) and projects named P1, P2… with one legend line each,
 * instead of repeating a 73-character id and a full path on every item. extract.ts maps the answer back.
 */
export function promptKeys(batch: EvidenceBatch): { items: Evidence[]; idOf: Map<string, string>; projects: string[]; projectOf: Map<string, string> } {
  const items = batch.evidence.filter((e) => !batch.dupOf?.[e.id]);
  const idOf = new Map(items.map((e, i) => [String(i + 1), e.id]));
  const projects = [...new Set(items.map((e) => e.project))];
  const projectOf = new Map(projects.map((p, i) => [`P${i + 1}`, p]));
  return { items, idOf, projects, projectOf };
}

export function buildExtractionPrompt(batch: EvidenceBatch, playbooks: PromptPlaybook[], known: readonly KnownRule[] = [], rejected: readonly string[] = []): string {
  const k = promptKeys(batch);
  const kk = knownKeys(known);
  const rj = rejectedLines(rejected);
  const projectKey = new Map(k.projects.map((p, i) => [p, `P${i + 1}`]));
  // Redacted again here: whatever stored text reaches a model goes through redact() on the way.
  const r = (s: string) => redact(s).text;
  const items = k.items.map((e, i) => {
    const o: Record<string, string> = { id: String(i + 1), project: projectKey.get(e.project)!, said: r(e.text) };
    if (batch.context[e.id]) o.replyingTo = r(batch.context[e.id]);
    if (batch.pasted?.[e.id]) o.pasted = r(batch.pasted[e.id]);
    if (batch.files?.[e.id]?.length) o.editing = r(batch.files[e.id].join(', '));
    return JSON.stringify(o);
  });
  return [
    'You are distilling one developer\'s personal working standards from things they actually said to their coding agents.',
    'Only the "said" field is the developer\'s own words and the only source of style. "replyingTo" (sent only with short or reacting messages) is the end of the agent message they were reacting to — use it only to understand what they were correcting. "pasted" is the start of text they pasted (logs, docs, notes, often written by an agent) — also only for understanding, never a source of their standards.',
    '',
    'Domains (the user\'s playbooks; answer with the id before the colon):',
    ...playbooks.map((p) => `- ${p.id}: ${p.covers || p.title}`),
    '',
    'Rule types:',
    '- rule: a standing preference or standard ("release notes are concise and thank users")',
    '- procedure: an ordered way of doing something ("bump version → update release notes → build with the script → install on phone → test")',
    '- environment: a fact about their setup ("iOS builds use build-ipa.sh"; "an Android phone is connected for testing")',
    '- redline: an action that would do serious harm that cannot be undone: losing or deleting real data, damaging a device, spending real money, or publishing/deploying/releasing without approval ("never delete photos on the test phone")',
    '',
    'Scope (which projects the rule is for):',
    '- "global": any project.',
    '- "has:<trait>" when it is only about one kind of project, by what it is built with: platforms mobile (iOS and Android), ios, android, web, backend (servers, APIs, their data); stacks expo, react-native, flutter, swiftui, nextjs, react, vue, svelte, node, python, go, rust, ruby; services supabase, firebase, postgres, stripe, revenuecat, docker; AI llm (apps calling language models), ml (training or running models). Several traits mean any of them: "has:ios,android".',
    '- "project:<the item\'s project key>" (for example "project:P1") when it is only about that one project.',
    'A testing-* domain already names its platform: give those rules "global", another trait or a project, never their own platform.',
    '',
    'Paths (optional): "editing" lists files the agent was changing around that message. Only when a rule is clearly about one part of a codebase (a folder, a kind of file), add "paths": up to 5 project-relative glob patterns, such as ["packages/ui/**"] or ["**/*.test.ts"], with no braces, commas or spaces (two kinds of file are two patterns). Prefer a folder or file-type pattern to single files. Leave "paths" out for rules about how they work in general.',
    '',
    'Instructions:',
    '- Extract durable, reusable standards: how they work, and the quality bar they hold, that would carry over to their next project. Skip one-off task instructions ("fix this bug", "open the file").',
    '- Skip product decisions: what one app does or offers its users — its features, pricing or business model, trial lengths, onboarding steps, which options a screen has, its wording or copy ("use a one-time purchase with a free tier", "offer a 7-day trial on first run", "give theme switching three options"). Those are the product\'s, not the developer\'s skill, even when said firmly.',
    '- Each candidate is one concise imperative sentence (at most about 30 words) about one habit, written in the language the developer mostly uses in these items. Two habits are two candidates.',
    '- Cite the ids that support it in evidenceIds, copied exactly from the items. Never cite an id that is not listed below.',
    '- Only a "never / don\'t / 不要" about that kind of irreversible harm is redline. Any other "never / don\'t" (about style, wording, docs, process, design) is a rule: "never drop the interview questions from the docs" is a rule, not a redline.',
    '- Do not include secrets, tokens, emails or personal data in any text.',
    '- If nothing durable is present, return {"candidates": []}.',
    ...(kk.lines.length
      ? [
          '',
          'Already learned (R = accepted rules, S = pending suggestions). When an item only says one of these again, do not write a candidate for it: add {"id": the key, "evidenceIds": the item ids} to "supports" instead. Write a candidate only for what none of them says.',
          ...kk.lines,
        ]
      : []),
    ...(rj.length
      ? [
          '',
          'The developer rejected these suggestions before. Do not suggest any of them again, reworded, narrowed to a project or split up; an item that only says one of them gets no candidate. A habit they clearly did not cover is fine.',
          ...rj,
        ]
      : []),
    '',
    `Return only JSON: {"candidates":[{"domain","type","scope","text","evidenceIds","paths"?}]${kk.lines.length ? ',"supports":[{"id","evidenceIds"}]' : ''}}`,
    '',
    'Projects:',
    ...k.projects.map((p, i) => `P${i + 1} = ${r(homeRelative(p))}`),
    '',
    'Items (one JSON object per line):',
    ...items,
  ].join('\n');
}
