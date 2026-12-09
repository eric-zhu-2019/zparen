// Edits the package lists in a Racket info.rkt and a Chez Akku.manifest as
// text, so the rest of the file, comments and layout included, stays as the
// user wrote it.

import { SCHEME } from "./syntax";
import { type Node, parse } from "./tree";

const code = (nodes: Node[]) => nodes.filter((n) => n.kind !== "comment" && n.kind !== "blockComment");
const slice = (text: string, n: Node | undefined) => (n ? text.slice(n.start, n.to) : "");

/** The name a package entry names: "name", ("name" #:version "1.0"), or an Akku name such as ((srfi s1) "^1.0"). */
function entryName(text: string, n: Node): string {
  const first = n.kind === "list" ? code(n.children)[0] : n;
  if (!first) return "";
  // Package names have no escapes, so the quotes are all there is to take off.
  if (first.kind === "string") return slice(text, first).slice(1, -1);
  return slice(text, first).replace(/\s+/g, " ");
}

/** `text` with `entry` at the end of `list`'s items. */
function append(text: string, list: Node, entry: string): string {
  const close = list.to - 1;
  return text.slice(0, close) + (code(list.children).length ? " " : "") + entry + text.slice(close);
}

/** `text` without the items of `list` that name `name`, and the space before each. */
function drop(text: string, list: Node, name: string, skip = 0): string {
  const items = code(list.children).slice(skip);
  for (let i = items.length - 1; i >= 0; i--) {
    if (entryName(text, items[i]) !== name) continue;
    let from = items[i].from;
    let to = items[i].to;
    if (i > 0) from = items[i - 1].to;
    else if (items.length > 1) to = items[1].from;
    else if (skip > 0) from = code(list.children)[skip - 1].to;
    text = text.slice(0, from) + text.slice(to);
  }
  return text;
}

/** The list a Racket `(define KEY '(...))` holds. */
function racketList(text: string, key: string): Node | null {
  for (const top of parse(SCHEME, text)) {
    if (top.kind !== "list") continue;
    const [head, name, value] = code(top.children);
    if (slice(text, head) === "define" && slice(text, name) === key && value?.kind === "list") return value;
  }
  return null;
}

export type RacketList = "deps" | "build-deps";

/** The packages info.rkt lists in `deps` and `build-deps`. */
export function racketPackages(text: string): { name: string; list: RacketList }[] {
  return (["deps", "build-deps"] as const).flatMap((list) => {
    const found = racketList(text, list);
    return found ? code(found.children).map((n) => ({ name: entryName(text, n), list })) : [];
  });
}

/** info.rkt with `name` in `list`, which is made when the file has none. Nothing changes when either list has it. */
export function addRacketPackage(text: string, name: string, list: RacketList): string {
  if (racketPackages(text).some((p) => p.name === name)) return text;
  const entry = JSON.stringify(name);
  const found = racketList(text, list);
  if (found) return append(text, found, entry);
  const end = text.replace(/\s*$/, "");
  return `${end}\n(define ${list} '(${entry}))\n`;
}

/** info.rkt without `name` in `deps` or `build-deps`. */
export function removeRacketPackage(text: string, name: string): string {
  for (const list of ["build-deps", "deps"]) {
    const found = racketList(text, list);
    if (found) text = drop(text, found, name);
  }
  return text;
}

export type AkkuList = "depends" | "depends/dev";

/** The (akku-package ...) form and its (depends ...) forms. */
function akkuForms(text: string) {
  const top = parse(SCHEME, text).find((n) => n.kind === "list" && slice(text, code(n.children)[0]) === "akku-package");
  if (!top) return null;
  const lists = code(top.children).filter((n) => n.kind === "list");
  const find = (key: AkkuList) => lists.find((n) => slice(text, code(n.children)[0]) === key) ?? null;
  return { top, depends: find("depends"), dev: find("depends/dev") };
}

/** The packages Akku.manifest lists, by name as written, such as "chez-srfi" or (srfi s1). */
export function akkuPackages(text: string): { name: string; list: AkkuList }[] {
  const forms = akkuForms(text);
  if (!forms) return [];
  return [
    ...(forms.depends ? code(forms.depends.children).slice(1).map((n) => ({ name: entryName(text, n), list: "depends" as const })) : []),
    ...(forms.dev ? code(forms.dev.children).slice(1).map((n) => ({ name: entryName(text, n), list: "depends/dev" as const })) : []),
  ];
}

/**
 * Akku.manifest with `name` and its version range in `list`, as `akku add` writes it.
 * A name in parentheses, such as (srfi s1), is written as it is, and any other in quotes.
 * Null when the file has no akku-package form.
 */
export function addAkkuPackage(text: string, name: string, range: string, list: AkkuList): string | null {
  const forms = akkuForms(text);
  if (!forms) return null;
  if (akkuPackages(text).some((p) => p.name === name)) return text;
  const entry = `(${name.startsWith("(") ? name : JSON.stringify(name)} ${JSON.stringify(range)})`;
  const found = list === "depends" ? forms.depends : forms.dev;
  if (found) return append(text, found, entry);
  const close = forms.top.to - 1;
  return `${text.slice(0, close)}\n  (${list} ${entry})${text.slice(close)}`;
}

/** Akku.manifest without `name` in `depends` or `depends/dev`. */
export function removeAkkuPackage(text: string, name: string): string {
  for (const key of ["depends/dev", "depends"] as const) {
    const found = akkuForms(text)?.[key === "depends" ? "depends" : "dev"];
    if (found) text = drop(text, found, name, 1);
  }
  return text;
}
