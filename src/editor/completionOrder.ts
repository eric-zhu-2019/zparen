// The order of symbol completions. Lisp knows only what it has loaded, so
// local names and the file's own definitions come from the text, and they
// come before names from elsewhere.

import type { Completion } from "../protocol/Completion";

export type Choice = {
  label: string;
  /** What Lisp said about the name, or null for a name only the text has. */
  item: Completion | null;
  local?: "variable" | "function";
  /** The form that defines the name at top level in this file, such as "defun". */
  defined?: string;
};

/**
 * Lisp's completions of `prefix` with the locals in scope and the file's
 * definitions, best first: the call's keyword arguments, then names that
 * start with the prefix before other fuzzy matches. Within each, locals come
 * first, then the file's and its package's names, then others, then SBCL's
 * own. Lisp's order holds among equals.
 */
export function orderCompletions(
  items: Completion[],
  prefix: string,
  locals: { name: string; fn: boolean }[],
  defined: { name: string; kind: string }[],
): Choice[] {
  const p = prefix.toLowerCase();
  const local = new Map(locals.map((l) => [l.name, l.fn ? ("function" as const) : ("variable" as const)]));
  const own = new Map(defined.map((d) => [d.name.toLowerCase(), d.kind]));
  const listed = new Set(items.map((i) => i.label.toLowerCase()));
  const extra = (n: string) => n.startsWith(p) && n !== p && !listed.has(n);
  const choices: Choice[] = [
    ...items.map((item) => {
      const n = item.label.toLowerCase();
      return { label: item.label, item, local: local.get(n), defined: own.get(n) };
    }),
    ...locals.filter((l) => extra(l.name)).map((l) => ({ label: l.name, item: null, local: local.get(l.name) })),
    ...[...own].filter(([n]) => extra(n) && !local.has(n)).map(([n, kind]) => ({ label: n, item: null, defined: kind })),
  ];
  const group = (c: Choice) => (c.local ? 0 : c.defined || c.item?.rank === 1 ? 1 : c.item?.rank === 3 ? 3 : 2);
  const key = (c: Choice) => [c.item?.rank === 0 ? 0 : 1, c.label.toLowerCase().startsWith(p) ? 0 : 1, group(c)];
  const compare = (a: number[], b: number[]) => {
    const j = a.findIndex((v, i) => v !== b[i]);
    return j < 0 ? 0 : a[j] - b[j];
  };
  return choices
    .map((c, i) => ({ c, k: [...key(c), i] }))
    .sort((a, b) => compare(a.k, b.k))
    .map(({ c }) => c);
}
