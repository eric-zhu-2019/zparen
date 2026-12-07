// The languages ZParen edits, and how a file or a code fence names one.

import { COMMON_LISP, RACKET, SCHEME, type Syntax } from "./lisp/syntax";

export type LanguageId = "common-lisp" | "coalton" | "chez" | "racket";

/** What a language's projects can do beyond the REPL, editor, debugger and docs that every language has. */
const FEATURES = [
  "packages", "systems", "dependencies", "hyperspec", "threads",
  "restarts", "inspector", "trace", "profile", "disassemble",
  "macrostep", "tests", "image", "rename", "learn", "plugins",
] as const;
export type Feature = (typeof FEATURES)[number];

const EVERY: ReadonlySet<Feature> = new Set(FEATURES);
const NONE: ReadonlySet<Feature> = new Set();

export type Language = {
  id: LanguageId;
  name: string;
  /** File name extensions, lower case, without the dot. */
  extensions: readonly string[];
  /** Names a Markdown code fence gives the language, lower case. */
  fences: readonly string[];
  syntax: Syntax;
  features: ReadonlySet<Feature>;
  /** What the status shows as running: Lisp for SBCL, else the Scheme. */
  runtime: string;
};

export const LANGUAGES: Record<LanguageId, Language> = {
  "common-lisp": { id: "common-lisp", name: "Common Lisp", extensions: ["lisp", "lsp", "cl", "asd", "ros"], fences: ["lisp", "common-lisp", "commonlisp", "cl"], syntax: COMMON_LISP, features: EVERY, runtime: "Lisp" },
  coalton: { id: "coalton", name: "Coalton", extensions: ["ct", "coal"], fences: ["coalton"], syntax: COMMON_LISP, features: EVERY, runtime: "Lisp" },
  chez: { id: "chez", name: "Chez Scheme", extensions: ["ss", "sls", "scm", "sld"], fences: ["scheme", "chez"], syntax: SCHEME, features: NONE, runtime: "Chez" },
  racket: { id: "racket", name: "Racket", extensions: ["rkt"], fences: ["racket"], syntax: RACKET, features: new Set(["tests"]), runtime: "Racket" },
};

const byExtension = new Map(Object.values(LANGUAGES).flatMap((l) => l.extensions.map((e) => [e, l] as const)));
const byFence = new Map(Object.values(LANGUAGES).flatMap((l) => l.fences.map((f) => [f, l] as const)));

/** The language of the file at PATH, from its extension, or null when ZParen does not know it. */
export function languageOf(path: string): Language | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? (byExtension.get(name.slice(dot + 1).toLowerCase()) ?? null) : null;
}

/** The language to edit the file at PATH as: its own, or Common Lisp when ZParen does not know it. */
export function languageFor(path: string): Language {
  return languageOf(path) ?? LANGUAGES["common-lisp"];
}

/** The language a Markdown code fence names, or null. */
export function fenceLanguage(fence: string): Language | null {
  return byFence.get(fence.toLowerCase()) ?? null;
}
