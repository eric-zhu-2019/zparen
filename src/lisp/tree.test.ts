import { describe, expect, it } from "vitest";
import { bodyEnd, bodyStart, breakpointForm, definitionOf, enclosingList, formAt, forms, headName, parse, parseRange, pathAt, type Node } from "./tree";
import { COMMON_LISP, RACKET, SCHEME } from "./syntax";

const show = (text: string, nodes: Node[]): string[] => nodes.map((n) => text.slice(n.from, n.to));

describe("formBefore", () => {
  it("picks the expression before point, as C-x C-e does", async () => {
    const { formBefore } = await import("./tree");
    const t = "(defun f () (list (+ 1 2) 'x))";
    const at = (marker: string, offset = marker.length) => {
      const n = formBefore(COMMON_LISP, t, t.indexOf(marker) + offset);
      return n ? t.slice(n.from, n.to) : null;
    };
    expect(at("(+ 1 2)")).toBe("(+ 1 2)");
    expect(at("'x")).toBe("'x");
    expect(at("(+ 1 2)", 3)).toBe("+");
    expect(at("(+ 1 2)", 4)).toBe("1");
    expect(formBefore(COMMON_LISP, t, t.length)).toMatchObject({ from: 0, to: t.length });
    expect(formBefore(COMMON_LISP, "  (a)", 1)).toBeNull();
  });
});

describe("parse", () => {
  it("reads nested lists, atoms, strings and comments with exact ranges", () => {
    const t = `(defun f (x) ; note\n  "doc (with parens)"\n  (+ x 1))`;
    const [top] = parse(COMMON_LISP, t);
    expect(top.kind).toBe("list");
    expect(t.slice(top.from, top.to)).toBe(t);
    expect(show(t, top.children)).toEqual(["defun", "f", "(x)", "; note", '"doc (with parens)"', "(+ x 1)"]);
    expect(show(t, forms(top.children))).toHaveLength(5);
  });

  it("attaches reader prefixes to the form they precede", () => {
    const t = "'(a) `(b ,c ,@d) #'car #+sbcl (e) #-(or ccl ecl) f";
    expect(show(t, parse(COMMON_LISP, t))).toEqual(["'(a)", "`(b ,c ,@d)", "#'car", "#+sbcl (e)", "#-(or ccl ecl) f"]);
    const [, quasi] = parse(COMMON_LISP, t);
    expect(show(t, quasi.children)).toEqual(["b", ",c", ",@d"]);
  });

  it("does not open lists on character literals or inside |symbols|", () => {
    const t = "(list #\\( #\\Space |a (b| c)";
    const [top] = parse(COMMON_LISP, t);
    expect(top.closed).toBe(true);
    expect(show(t, top.children)).toEqual(["list", "#\\(", "#\\Space", "|a (b|", "c"]);
  });

  it("honours backslash escapes inside |symbols|", () => {
    const t = "(a :|>\\|| b)";
    expect(show(t, parse(COMMON_LISP, t)[0].children)).toEqual(["a", ":|>\\||", "b"]);
  });

  it("keeps vectors and nested block comments", () => {
    const t = "#(1 2) #| a #| b |# c |# x";
    expect(show(t, parse(COMMON_LISP, t))).toEqual(["#(1 2)", "#| a #| b |# c |#", "x"]);
  });

  it("marks unclosed lists instead of guessing", () => {
    const t = "(defun f (x";
    const [top] = parse(COMMON_LISP, t);
    expect(top.closed).toBe(false);
    expect(top.to).toBe(t.length);
    expect(top.children[2].closed).toBe(false);
  });
});

describe("parseRange", () => {
  it("parses part of a text with ranges in the whole text", () => {
    const t = "(a #+(or sbcl\n      ccl) b)";
    const from = t.indexOf("(or");
    const [feature] = parseRange(COMMON_LISP, t, from, t.indexOf(" b)"));
    expect(show(t, [feature])).toEqual(["(or sbcl\n      ccl)"]);
    expect(show(t, feature.children)).toEqual(["or", "sbcl", "ccl"]);
  });
});

describe("positions", () => {
  const t = "(a (b c) d)";
  const nodes = parse(COMMON_LISP, t);

  it("finds the innermost enclosing list", () => {
    expect(show(t, [enclosingList(nodes, t.indexOf("c"))!])).toEqual(["(b c)"]);
    expect(show(t, [enclosingList(nodes, t.indexOf("d"))!])).toEqual([t]);
    expect(enclosingList(nodes, 0)).toBeNull();
    expect(enclosingList(nodes, t.length)).toBeNull();
  });

  it("finds the form the cursor touches", () => {
    expect(show(t, [formAt(nodes, t.indexOf("(b"))!])).toEqual(["(b c)"]);
    expect(show(t, [formAt(nodes, t.indexOf(") d"))!])).toEqual(["c"]);
    expect(pathAt(nodes, t.indexOf("b")).map((n) => n.kind)).toEqual(["list", "list", "atom"]);
  });

  it("names a list's head", () => {
    expect(headName(t, nodes[0])).toBe("a");
  });

  it("finds a list's body inside its delimiters", () => {
    const v = "'#(1 2) (a";
    const [vector, open] = parse(COMMON_LISP, v);
    expect(v.slice(bodyStart(v, vector), bodyEnd(vector))).toBe("1 2");
    expect(v.slice(bodyStart(v, open), bodyEnd(open))).toBe("a");
  });
});

describe("definitions", () => {
  it("lists top-level definitions with their names", async () => {
    const { definitions } = await import("./tree");
    const t = "(in-package :x)\n(defun f (a) a)\n(defstruct (point (:conc-name p-)) x y)\n(define-condition oops (error) ())\n#+sbcl (defvar *v* 1)";
    expect(definitions(COMMON_LISP, t).map((d) => `${d.kind} ${d.name}`)).toEqual(["defun f", "defstruct point", "define-condition oops", "defvar *v*"]);
  });
});

describe("breakpointForm", () => {
  const text = '(defun main ()\n  (let ((a (greet "x")))\n    (write-line a)))\n';
  const line = (n: number) => {
    const lines = text.split("\n");
    const from = lines.slice(0, n - 1).join("\n").length + (n > 1 ? 1 : 0);
    return [from, from + lines[n - 1].length] as const;
  };
  const picked = (n: number) => {
    const r = breakpointForm(COMMON_LISP, text, ...line(n));
    return r && text.slice(r.from, r.to);
  };

  it("takes the first call starting on the line", () => {
    expect(picked(2)).toBe('(let ((a (greet "x")))\n    (write-line a))');
    expect(picked(3)).toBe("(write-line a)");
  });

  it("never takes a top-level form or a list that is not a call", () => {
    expect(picked(1)).toBeNull();
  });
});

describe("finding a definition in unloaded source", () => {
  it("matches the symbol's name in any case and package", () => {
    const text = '(in-package #:app)\n\n(defun greet (name) name)\n(defmacro with-x (&body b) b)\n(defun (setf thing) (v) v)\n';
    expect(definitionOf(COMMON_LISP, text, "greet")).toBe(text.indexOf("(defun greet"));
    expect(definitionOf(COMMON_LISP, text, "APP::GREET")).toBe(text.indexOf("(defun greet"));
    expect(definitionOf(COMMON_LISP, text, "with-x")).toBe(text.indexOf("(defmacro"));
    expect(definitionOf(COMMON_LISP, text, "missing")).toBeNull();
  });
});

describe("parse with Scheme syntax", () => {
  const kinds = (text: string, nodes: Node[]): string[] => nodes.map((n) => `${n.kind} ${text.slice(n.from, n.to)}`);

  it("reads [ ] as a list, which closes with the bracket that matches", () => {
    const t = "(let ([x 1] [y 2]) x)";
    const [top] = parse(SCHEME, t);
    const bindings = top.children[1];
    expect(show(t, bindings.children)).toEqual(["[x 1]", "[y 2]"]);
    expect(bindings.children.every((n) => n.kind === "list" && n.closed)).toBe(true);
  });

  it("keeps [ ] as name characters in Common Lisp, as before", () => {
    expect(show("[x 1]", parse(COMMON_LISP, "[x 1]"))).toEqual(["[x", "1]"]);
  });

  it("reads #; and the datum after it as one comment, a list with all it holds", () => {
    const t = "(f a #;(g (h b)) c #; d e)";
    const [top] = parse(SCHEME, t);
    expect(kinds(t, top.children)).toEqual(["atom f", "atom a", "blockComment #;(g (h b))", "atom c", "blockComment #; d", "atom e"]);
    expect(forms(top.children).map((n) => t.slice(n.from, n.to))).toEqual(["f", "a", "c", "e"]);
  });

  it("comments out a quoted datum with its quote, and nothing past a close paren", () => {
    const t = "(a #;'(b) c) (d #;) e";
    const [a, d, e] = parse(SCHEME, t);
    expect(kinds(t, a.children)).toEqual(["atom a", "blockComment #;'(b)", "atom c"]);
    expect(kinds(t, d.children)).toEqual(["atom d"]);
    expect(kinds(t, [e])).toEqual(["atom e"]);
  });

  it("reads #; as a name in Common Lisp, as before", () => {
    expect(parse(COMMON_LISP, "#;(a)").map((n) => n.kind)).not.toContain("blockComment");
  });

  it("reads #' #` #, and #,@ as prefixes of the form after them", () => {
    const t = "#'x #`(a #,b #,@c)";
    const [x, q] = parse(RACKET, t);
    expect(show(t, [x, q])).toEqual(["#'x", "#`(a #,b #,@c)"]);
    expect(show(t, q.children)).toEqual(["a", "#,b", "#,@c"]);
  });

  it("reads #t, #f, #\\[, and #+ as atoms, with no feature expressions", () => {
    const t = "(list #t #false #\\[ #+x y)";
    expect(show(t, parse(SCHEME, t)[0].children)).toEqual(["list", "#t", "#false", "#\\[", "#+x", "y"]);
  });

  it("finds Scheme definitions, including (define (name args) ...)", () => {
    const t = "(define (square x) (* x x))\n(define-record-type point (make-point x y) point?)\n(define pi 3.14)";
    expect(definitionOf(SCHEME, t, "square")).toBe(0);
    expect(definitionOf(SCHEME, t, "pi")).toBe(t.indexOf("(define pi"));
    expect(definitionOf(SCHEME, t, "PI")).toBeNull();
    expect(definitionOf(COMMON_LISP, "(defun square (x) x)", "CL-USER::SQUARE")).toBe(0);
  });
});
