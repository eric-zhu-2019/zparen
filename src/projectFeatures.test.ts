import { describe, expect, it } from "vitest";
import type { DepManager } from "./protocol/DepManager";
import type { ProjectLanguage } from "./protocol/ProjectLanguage";
import { hasFeature, promptName, useStore } from "./store";

const with_ = (language: ProjectLanguage, managers: DepManager[]) => ({
  status: { ...useStore.getState().status, project: { root: "/p", name: "p", language, managers } },
});

describe("a project's features", () => {
  it("give a Racket package its dependencies and every Racket project its tests", () => {
    expect(hasFeature("dependencies", with_("racket", [{ kind: "raco" }]))).toBe(true);
    expect(hasFeature("dependencies", with_("racket", []))).toBe(false);
    expect(hasFeature("tests", with_("racket", []))).toBe(true);
    expect(hasFeature("systems", with_("racket", [{ kind: "raco" }]))).toBe(false);
  });

  it("give a Chez project dependencies only with Akku, and never tests", () => {
    expect(hasFeature("dependencies", with_("chez", [{ kind: "akku" }]))).toBe(true);
    expect(hasFeature("dependencies", with_("chez", []))).toBe(false);
    expect(hasFeature("tests", with_("chez", [{ kind: "akku" }]))).toBe(false);
  });

  it("let Racket and Chez step macros", () => {
    expect(hasFeature("macrostep", with_("racket", []))).toBe(true);
    expect(hasFeature("macrostep", with_("chez", []))).toBe(true);
  });

  it("leave Common Lisp with every feature", () => {
    for (const f of ["dependencies", "tests", "systems", "packages"] as const) expect(hasFeature(f, with_("common-lisp", []))).toBe(true);
  });
});

describe("the REPL prompt's name", () => {
  it("names the Racket module the REPL is in from the project folder", () => {
    expect(promptName("COMMON-LISP-USER", with_("racket", []))).toBe("racket");
    expect(promptName("/p/tests/main-test.rkt", with_("racket", []))).toBe("tests/main-test.rkt");
    expect(promptName("/elsewhere/x.rkt", with_("racket", []))).toBe("/elsewhere/x.rkt");
  });

  it("names the package in Common Lisp and the language in Chez", () => {
    expect(promptName("COMMON-LISP-USER", with_("common-lisp", []))).toBe("CL-USER");
    expect(promptName("MY-APP", with_("common-lisp", []))).toBe("MY-APP");
    expect(promptName("COMMON-LISP-USER", with_("chez", []))).toBe("chez");
  });
});
