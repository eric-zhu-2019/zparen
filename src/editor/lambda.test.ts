import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { COMMON_LISP, RACKET } from "../lisp/syntax";
import { buildDocument } from "./lispSyntax";
import { lambdaSymbols } from "./lambda";

const found = (syntax: typeof COMMON_LISP, source: string) =>
  lambdaSymbols(buildDocument(syntax, source), Text.of(source.split("\n"))).map(([from, to]) => source.slice(from, to));

describe("the lambda symbols shown as λ", () => {
  it("are each lambda symbol in code and quoted data, in any case", () => {
    expect(found(COMMON_LISP, "(mapcar (lambda (x) x) '(lambda)) #'(LAMBDA () 1)")).toEqual(["lambda", "lambda", "LAMBDA"]);
    expect(found(RACKET, "(map (lambda [x] x) xs)")).toEqual(["lambda"]);
  });

  it("leave out strings, comments and longer symbols", () => {
    expect(found(COMMON_LISP, '"lambda" ; lambda\n#| lambda |# lambda-list my-lambda :lambda (f lambda- x)')).toEqual([]);
  });
});
