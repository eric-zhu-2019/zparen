import { describe, expect, it } from "vitest";
import { fenceLanguage, languageOf } from "./language";

const NAMES = ["a.lisp", "a.LISP", "a.lsp", "a.cl", "a.asd", "a.ros", "a.ct", "a.coal", "a.txt", "lisp", ".lisp", "dir.lisp/a.md", "a.lisp.bak", "a.rkt", "a.ss", "a.sls", "a.scm", "a.sld"];

describe("languageOf", () => {
  it("finds the same Common Lisp files the REPL followed before", () => {
    const before = (p: string) => /\.(lisp|lsp|cl|asd|ros)$/i.test(p);
    for (const n of NAMES.filter((n) => n !== ".lisp")) expect(languageOf(n)?.id === "common-lisp", n).toBe(before(n));
  });

  it("marks the files the sidebar marked before, and Scheme and Racket files", () => {
    const before = (n: string) => /\.(lisp|asd|lsp|cl|ct|coal)$/.test(n);
    const added = new Set(["a.LISP", "a.ros", "a.rkt", "a.ss", "a.sls", "a.scm", "a.sld"]);
    for (const n of NAMES.filter((n) => n !== ".lisp")) expect(languageOf(n) !== null, n).toBe(before(n) || added.has(n));
  });

  it("names each language", () => {
    expect([languageOf("x/main.rkt")?.id, languageOf("lib.sls")?.id, languageOf("a.coal")?.id]).toEqual(["racket", "chez", "coalton"]);
  });
});

describe("fenceLanguage", () => {
  it("colors the fences it colored before, and Scheme and Racket fences", () => {
    const before = (f: string) => /^(lisp|common-lisp|commonlisp|cl|coalton)$/i.test(f);
    for (const f of ["lisp", "Lisp", "common-lisp", "commonlisp", "cl", "coalton", "", "python", "elisp"]) expect(fenceLanguage(f) !== null, f).toBe(before(f));
    expect([fenceLanguage("scheme")?.id, fenceLanguage("racket")?.id]).toEqual(["chez", "racket"]);
  });
});
