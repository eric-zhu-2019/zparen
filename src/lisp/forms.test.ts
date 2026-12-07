import { describe, expect, it } from "vitest";
import { autodocForm, formAtOrBefore, isComplete, packageAt, symbolAt, topLevelForms } from "./forms";
import { COMMON_LISP, SCHEME } from "./syntax";

const src = `(in-package :my-app)

;; a (comment) with parens
(defun greet (name)
  "Say \\"hi\\" (loudly)"
  (format nil "Hello, ~a" name))

#+sbcl (defvar *x* #\\()
'(a b)
`;

describe("topLevelForms", () => {
  it("skips parens in strings, comments and character literals", () => {
    const forms = topLevelForms(COMMON_LISP, src).map((r) => src.slice(r.from, r.to));
    expect(forms).toEqual([
      "(in-package :my-app)",
      `(defun greet (name)\n  "Say \\"hi\\" (loudly)"\n  (format nil "Hello, ~a" name))`,
      "(defvar *x* #\\()",
      "'(a b)",
    ]);
  });

  it("finds the form under or before the cursor", () => {
    const inside = src.indexOf("format");
    expect(src.slice(formAtOrBefore(COMMON_LISP, src, inside)!.from, formAtOrBefore(COMMON_LISP, src, inside)!.to)).toMatch(/^\(defun greet/);
    const after = src.indexOf("name))") + 6;
    expect(src.slice(formAtOrBefore(COMMON_LISP, src, after)!.from, after)).toMatch(/^\(defun greet/);
  });
});

describe("packageAt", () => {
  it("uses the last in-package before the cursor", () => {
    expect(packageAt(src, src.length)).toBe("MY-APP");
    expect(packageAt("(in-package #:foo) (in-package \"BAR\")", 40)).toBe("BAR");
    expect(packageAt("(defun f ())", 5)).toBeNull();
  });

  it("reads the package form a Coalton .coal file starts with", () => {
    const coal = ";; Shapes.\n(package zen-shapes\n  (import coalton-prelude))\n\n(define (area r) (* r r))\n";
    expect(packageAt(coal, coal.length)).toBe("ZEN-SHAPES");
    expect(packageAt("(defun f () (package x))", 20), "only as the first form").toBeNull();
  });
});

describe("symbolAt", () => {
  it("reads symbols including package prefixes and #'", () => {
    const t = "(mapcar #'alexandria:flatten xs)";
    expect(symbolAt(COMMON_LISP, t, t.indexOf("flatten"))?.name).toBe("alexandria:flatten");
    expect(symbolAt(COMMON_LISP, t, 3)?.name).toBe("mapcar");
    expect(symbolAt(COMMON_LISP, "(+ 1 22)", 6)).toBeNull();
  });

  it("reads brackets as part of a Common Lisp symbol, and as parentheses in Scheme", () => {
    expect(symbolAt(COMMON_LISP, "(aref foo[1] 0)", 7)?.name).toBe("foo[1]");
    expect(symbolAt(SCHEME, "(let ([x 1]) x)", 7)?.name).toBe("x");
  });
});

describe("autodocForm", () => {
  it("marks the cursor in the innermost call", () => {
    const t = "(defun f () (with-open-file (s ";
    expect(autodocForm(COMMON_LISP, t, t.length)).toEqual(["with-open-file", ["s", "", { cursor: true }]]);
  });

  it("marks the argument being typed", () => {
    const t = "(mapcar #'car li";
    expect(autodocForm(COMMON_LISP, t, t.length)).toEqual(["mapcar", "#'car", "li", { cursor: true }]);
  });

  it("returns null outside any call", () => {
    expect(autodocForm(COMMON_LISP, "(a b) ", 6)).toBeNull();
  });
});

describe("isComplete", () => {
  it("knows when REPL input is ready to send", () => {
    expect(isComplete(COMMON_LISP, "(+ 1 2)")).toBe(true);
    expect(isComplete(COMMON_LISP, "(+ 1")).toBe(false);
    expect(isComplete(COMMON_LISP, '"abc')).toBe(false);
    expect(isComplete(COMMON_LISP, "*package*")).toBe(true);
    expect(isComplete(COMMON_LISP, "   ")).toBe(false);
    expect(isComplete(COMMON_LISP, "(list #\\()")).toBe(true);
  });
});

describe("listEnd", () => {
  it("finds the matching close paren", async () => {
    const { listEnd } = await import("./forms");
    const t = '(a (b ")") #\\) c) d';
    expect(t.slice(0, listEnd(COMMON_LISP, t, 0))).toBe('(a (b ")") #\\) c)');
    expect(listEnd(COMMON_LISP, "(a (b", 0)).toBeUndefined();
  });
});
