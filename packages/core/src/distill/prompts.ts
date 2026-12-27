/**
 * What the user can edit in the prompts sent to the model (Settings → Prompts), and the edits (config `prompts`).
 *
 * Each prompt is fixed text with named sections in it. A section is judgement (what to learn, what counts as the same
 * rule); what the code reads or enforces (ids, types, limits, the answer format, the red line definition) is fixed, so
 * no edit can make an answer unreadable. With nothing edited the prompts are exactly the defaults below in place.
 */
import { CoreError } from '../errors.js';
import { redact } from '../redact.js';

export const PROMPT_IDS = ['reading', 'combining', 'comparing', 'playbooks', 'wording'] as const;
export type PromptId = (typeof PROMPT_IDS)[number];

interface Section {
  prompt: PromptId;
  text: string;
  /** What emptying it does: nothing is skipped, or the check is off and its part of the answer ignored; 'extra' starts empty, for whatever the other sections have no place for. Else it needs text. */
  empty?: 'nothing' | 'off' | 'extra';
}

const SECTIONS = {
  'reading.learn': {
    prompt: 'reading',
    text: '- Extract durable, reusable standards: how they work, and the quality bar they hold, that would carry over to their next project. Skip one-off task instructions ("fix this bug", "open the file").',
  },
  'reading.skip': {
    prompt: 'reading',
    empty: 'nothing',
    text: '- Skip product decisions: what one app does or offers its users — its features, pricing or business model, trial lengths, onboarding steps, which options a screen has, its wording or copy ("use a one-time purchase with a free tier", "offer a 7-day trial on first run", "give theme switching three options"). Those are the product\'s, not the developer\'s skill, even when said firmly.',
  },
  'reading.wording': {
    prompt: 'reading',
    text: '- Each candidate is one concise imperative sentence (at most about 30 words) about one habit, written in the language the developer mostly uses in these items. Two habits are two candidates.',
  },
  'reading.extra': { prompt: 'reading', empty: 'extra', text: '' },
  'combining.same': {
    prompt: 'combining',
    text: '- Do not group items that only share a topic, or where one is a narrower or broader version of the other.',
  },
  'combining.related': {
    prompt: 'combining',
    empty: 'off',
    text: 'items where one says part of what another says, or only adds a detail, an example or a condition to it, so the developer would otherwise review the same habit twice; e.g. a procedure and a rule covering the same audit-and-fix loop. Not items that merely share a topic or area: "keep screens consistent" and "keep Settings simple" are two habits, not one.',
  },
  'combining.conflicts': {
    prompt: 'combining',
    empty: 'off',
    text: 'that cannot both be followed in the same project, e.g. "never push unless told" and "commit and push straight to main". A candidate against an "accepted" rule counts too. Not items that apply to different projects or situations.',
  },
  'combining.product': {
    prompt: 'combining',
    empty: 'off',
    text: 'product decisions rather than the developer\'s working standards: what one app does or offers its users (its features, pricing or business model, trial lengths, onboarding steps, which options a screen has, its copy). How the developer works or the quality bar they hold across projects is not a product decision.',
  },
  'combining.extra': { prompt: 'combining', empty: 'extra', text: '' },
  'comparing.merge': {
    prompt: 'comparing',
    empty: 'off',
    text: 'groups of rules an agent would follow better as one: they say the same thing, or cover the same moment and the same kind of work (several audits to run after finishing, several ways to check a screen), so the agent has to piece one instruction together from several. Not rules that only share a topic.',
  },
  'comparing.conflicts': {
    prompt: 'comparing',
    empty: 'off',
    text: 'where following one breaks the other in the same situation, e.g. "commit means commit only, never push" and "when asked to commit, push to main", or "bump the version for a release" and "never change the version without asking". Not a general rule and its stated exception.',
  },
  'comparing.extra': { prompt: 'comparing', empty: 'extra', text: '' },
  'playbooks.worth': {
    prompt: 'playbooks',
    text: '- no existing playbook already covers that theme (a rule filed in the wrong playbook is not a reason);\n- the theme carries over to other projects, not one product.',
  },
  'playbooks.extra': { prompt: 'playbooks', empty: 'extra', text: '' },
  'wording.how': {
    prompt: 'wording',
    text: 'Rewrite each so an agent cannot miss or misread it: keep the meaning and the language it is written in; make it specific, imperative and checkable; name the trigger ("before …", "whenever …") when the quotes show one. Under 45 words. Do not add requirements the quotes do not support.',
  },
  'wording.extra': { prompt: 'wording', empty: 'extra', text: '' },
} as const satisfies Record<string, Section>;

export type SectionId = keyof typeof SECTIONS;
const SECTION_IDS = Object.keys(SECTIONS) as SectionId[];
const isSection = (id: string): id is SectionId => Object.hasOwn(SECTIONS, id);
const section = (id: SectionId): Section => SECTIONS[id];

/** Longest text of one section. */
export const MAX_SECTION_CHARS = 4000;

/** An edited section: its text, and the default it was edited from (a newer default is offered, never put in silently). */
export interface PromptEdit {
  text: string;
  base: string;
}
export type PromptEdits = Partial<Record<string, PromptEdit>>;

/** A section's text as it goes into a prompt; '' when the user emptied one that may be empty. */
export type Say = (id: SectionId) => string;
export const defaultSay: Say = (id) => section(id).text;

const clean = (s: string) => s.replace(/\r\n?/g, '\n').trim();
/** Whether a text can be used for a section (config.json may have been edited by hand). */
const usable = (id: SectionId, text: string) => text.length <= MAX_SECTION_CHARS && (!!text || !!section(id).empty);

/** The user's texts where there are any, redacted like everything else that reaches a model; else the defaults. */
export function sayWith(edits: PromptEdits): Say {
  return (id) => {
    const e = edits[id];
    const text = e && clean(e.text);
    return text === undefined || !usable(id, text) ? section(id).text : redact(text).text;
  };
}

/** The line a section fills: nothing when the section is empty. */
export const line = (text: string, before = '', after = ''): string[] => (text ? [`${before}${text}${after}`] : []);

/** The user's own additions to a prompt, before its answer format; no line when there are none. */
export const extraLine = (say: Say, id: PromptId): string[] =>
  line(say(`${id}.extra`), '- Also, from the developer. Where this differs from the points above, follow this; rule types, limits, ids and the answer format stay as described: ');

function checked(id: string, text: unknown): string {
  if (!isSection(id)) throw new CoreError(400, `unknown prompt section ${id}`);
  if (typeof text !== 'string') throw new CoreError(400, 'a prompt section must be text');
  const t = clean(text);
  if (t.length > MAX_SECTION_CHARS) throw new CoreError(400, `a prompt section is at most ${MAX_SECTION_CHARS} characters`);
  if (!t && !section(id).empty) throw new CoreError(400, 'this part of the prompt needs text');
  return t;
}

/**
 * Saves edits from a config patch. Per section: text (the default's own text, or null, removes the edit), or
 * `{ keep: true }` to keep an edit after the default changed (it is compared with the new default from then on).
 */
export function mergePrompts(cur: PromptEdits, patch: unknown): PromptEdits {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new CoreError(400, 'prompts must be an object');
  const out = { ...cur };
  for (const [id, v] of Object.entries(patch)) {
    if (!isSection(id)) throw new CoreError(400, `unknown prompt section ${id}`);
    if (v === null) delete out[id];
    else if (typeof v === 'object' && (v as { keep?: unknown }).keep === true) {
      if (out[id]) out[id] = { ...out[id], base: section(id).text };
    } else {
      const text = checked(id, v);
      if (text === section(id).text) delete out[id];
      else out[id] = { text, base: out[id]?.base ?? section(id).text };
    }
  }
  return out;
}

/** Unsaved texts of one prompt's sections over the saved ones, checked the same way (Try). */
export function withDraft(edits: PromptEdits, prompt: PromptId, draft: unknown): PromptEdits {
  const own = Object.entries((draft ?? {}) as Record<string, unknown>);
  if (own.some(([id]) => isSection(id) && section(id).prompt !== prompt)) throw new CoreError(400, `not a section of ${prompt}`);
  return mergePrompts(edits, Object.fromEntries(own));
}

export interface PromptView {
  id: PromptId;
  sections: { id: SectionId; text: string; default: string; edited: boolean; empty?: Section['empty']; /** The old default, when it changed since the edit. */ changedFrom?: string }[];
  /** The whole prompt in order: fixed text, and where each section goes. Data shows as "[…]". */
  parts: ({ text: string } | { section: SectionId })[];
}

/** Every prompt for Settings. `templates` builds each one with stand-ins for its data (core.ts). */
export function describePrompts(edits: PromptEdits, templates: Record<PromptId, (say: Say) => string>): PromptView[] {
  return PROMPT_IDS.map((id) => ({
    id,
    sections: SECTION_IDS.filter((s) => section(s).prompt === id).map((s) => {
      const e = edits[s];
      const text = e && clean(e.text);
      const edited = text !== undefined && usable(s, text);
      return {
        id: s,
        text: edited ? text : section(s).text,
        default: section(s).text,
        edited,
        ...(section(s).empty ? { empty: section(s).empty } : {}),
        ...(edited && e!.base !== section(s).text ? { changedFrom: e!.base } : {}),
      };
    }),
    parts: templates[id]((s) => `\u0000${s}\u0000`)
      .split('\u0000')
      .map((x, i) => (i % 2 ? { section: x as SectionId } : { text: x }))
      .filter((p) => !('text' in p) || p.text),
  }));
}
