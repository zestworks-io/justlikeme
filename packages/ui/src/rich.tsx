import { Fragment, type ReactNode } from 'react';

/**
 * A translated sentence with elements in it: `rich(t('Links to {path}'), { path: <code>…</code> })`.
 * The sentence stays whole for the translation (so Chinese can reorder around {path}); each {name} becomes its element.
 * A {name} with no element is left as written.
 */
export function rich(text: string, nodes: Record<string, ReactNode>): ReactNode {
  return text.split(/\{(\w+)\}/).map((part, i) => <Fragment key={i}>{i % 2 ? (part in nodes ? nodes[part] : `{${part}}`) : part}</Fragment>);
}

/** A sentence with a `command` in it, shown as code. */
export const ticks = (text: string): ReactNode => text.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
