import { describe, expect, it } from "vitest";
import { orderCompletions } from "./completionOrder";
import type { Completion } from "../protocol/Completion";

const item = (label: string, rank = 2, flags = "-f------"): Completion => ({ label, flags, rank, arglist: null, doc: null });
const labels = (...args: Parameters<typeof orderCompletions>) => orderCompletions(...args).map((c) => c.label);

describe("orderCompletions", () => {
  it("puts the package's own names before others that start the same", () => {
    expect(labels([item("make-list"), item("make-array"), item("make-widget", 1)], "mak", [], [])).toEqual(["make-widget", "make-list", "make-array"]);
  });

  it("puts names that start with the prefix before other fuzzy matches", () => {
    expect(labels([item("most-negative-fixnum", 1), item("multiple-value-bind")], "mu", [], [])).toEqual(["multiple-value-bind", "most-negative-fixnum"]);
  });

  it("puts SBCL's own names last", () => {
    expect(labels([item("map-backtrace", 3), item("mapc"), item("mapcar")], "map", [], [])).toEqual(["mapc", "mapcar", "map-backtrace"]);
  });

  it("adds locals and the file's definitions that Lisp does not know yet, locals first", () => {
    const choices = orderCompletions([item("result")], "res", [{ name: "result-rows", fn: false }], [{ name: "reset-table", kind: "defun" }]);
    expect(choices.map((c) => [c.label, c.local ?? c.defined ?? "lisp"])).toEqual([
      ["result-rows", "variable"],
      ["reset-table", "defun"],
      ["result", "lisp"],
    ]);
  });

  it("does not offer the name being typed, nor repeat what Lisp lists", () => {
    expect(labels([item("count-rows", 1)], "count", [{ name: "count", fn: false }, { name: "count-rows", fn: false }], [{ name: "count-rows", kind: "defun" }])).toEqual(["count-rows"]);
  });

  it("puts the call's keyword arguments first", () => {
    expect(labels([item(":temp", 2, "b-------"), item(":test", 0, ""), item(":test-not", 0, "")], ":te", [], [])).toEqual([":test", ":test-not", ":temp"]);
  });
});
