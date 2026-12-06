import { readFileSync } from "node:fs";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { RACKET, SCHEME, type Syntax } from "../lisp/syntax";
import { lispIndentation, reindentRange } from "./indent";
import { editorSyntax } from "./syntax";

const reindent = (syntax: Syntax, text: string) => {
  const state = EditorState.create({ doc: text, extensions: [editorSyntax.of(syntax), lispIndentation(() => ({}))] });
  return state.update(reindentRange(state, 0, text.length)).state.doc.toString();
};

const strip = (text: string) => text.replace(/^[ \t]+/gm, "");

describe("Scheme indentation", () => {
  it("indents a library the way Emacs's scheme-mode does", () => {
    const emacs = readFileSync(new URL("./fixtures/scheme-indent.scm", import.meta.url), "utf8");
    expect(reindent(SCHEME, strip(emacs))).toBe(emacs);
  });

  it("indents a named let's body under its name, and a plain let's under the bindings", () => {
    expect(reindent(SCHEME, "(let loop ([i 0])\n(loop i))")).toBe("(let loop ([i 0])\n  (loop i))");
    expect(reindent(SCHEME, "(let\n([i 0])\n(f i))")).toBe("(let\n    ([i 0])\n  (f i))");
  });

  it("indents Racket's for/fold with two special arguments", () => {
    expect(reindent(RACKET, "(for/fold ([acc 0])\n([x xs])\n(+ acc x))")).toBe("(for/fold ([acc 0])\n    ([x xs])\n  (+ acc x))");
  });

  it("keeps case: Define is a call, not a definition", () => {
    expect(reindent(SCHEME, "(Define (f x)\nx)")).toBe("(Define (f x)\n        x)");
  });
});
