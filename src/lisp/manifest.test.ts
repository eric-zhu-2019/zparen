import { describe, expect, it } from "vitest";
import { addAkkuPackage, addRacketPackage, akkuPackages, racketPackages, removeAkkuPackage, removeRacketPackage } from "./manifest";

const INFO = `#lang info
(define collection "app")
;; What the app needs.
(define deps '("base" ("gui-lib" #:version "1.3")))
(define build-deps '("rackunit-lib"))
`;

describe("info.rkt", () => {
  it("lists deps and build-deps, with versioned entries by name", () => {
    expect(racketPackages(INFO)).toEqual([
      { name: "base", list: "deps" },
      { name: "gui-lib", list: "deps" },
      { name: "rackunit-lib", list: "build-deps" },
    ]);
  });

  it("adds a package at the end of its list and keeps the rest as written", () => {
    expect(addRacketPackage(INFO, "json", "deps")).toBe(INFO.replace(`#:version "1.3"))`, `#:version "1.3") "json")`));
    expect(addRacketPackage(INFO, "doc-coverage", "build-deps")).toContain(`'("rackunit-lib" "doc-coverage")`);
  });

  it("adds nothing when either list has the package", () => {
    expect(addRacketPackage(INFO, "rackunit-lib", "deps")).toBe(INFO);
    expect(addRacketPackage(INFO, "gui-lib", "build-deps")).toBe(INFO);
  });

  it("makes a list the file does not have", () => {
    const bare = `#lang info\n(define collection "app")\n`;
    expect(addRacketPackage(bare, "base", "deps")).toBe(`#lang info\n(define collection "app")\n(define deps '("base"))\n`);
  });

  it("removes a package from either list, versioned or not", () => {
    expect(removeRacketPackage(INFO, "gui-lib")).toContain(`(define deps '("base"))`);
    expect(removeRacketPackage(INFO, "base")).toContain(`(define deps '(("gui-lib" #:version "1.3")))`);
    expect(removeRacketPackage(INFO, "rackunit-lib")).toContain(`(define build-deps '())`);
    expect(removeRacketPackage(INFO, "no-such")).toBe(INFO);
  });
});

const MANIFEST = `#!r6rs ; -*- mode: scheme -*-
(akku-package ("app" "0.1.0")
  (synopsis "An app")
  (depends ("chez-srfi" "^0.0.0-akku") ((arvyy interface) "^1.0.0"))
  (depends/dev ("chibi-test" "*")))
`;

describe("Akku.manifest", () => {
  it("lists depends and depends/dev, a name in parentheses as written", () => {
    expect(akkuPackages(MANIFEST)).toEqual([
      { name: "chez-srfi", list: "depends" },
      { name: "(arvyy interface)", list: "depends" },
      { name: "chibi-test", list: "depends/dev" },
    ]);
  });

  it("adds a package with its range, as akku add writes it", () => {
    expect(addAkkuPackage(MANIFEST, "wak-fmt", "^0.0.0", "depends")).toContain(`((arvyy interface) "^1.0.0") ("wak-fmt" "^0.0.0"))`);
    expect(addAkkuPackage(MANIFEST, "(srfi s1)", "*", "depends/dev")).toContain(`(depends/dev ("chibi-test" "*") ((srfi s1) "*"))`);
  });

  it("makes a depends form the manifest does not have", () => {
    const bare = `(akku-package ("app" "0.1.0")\n  (synopsis "An app"))\n`;
    expect(addAkkuPackage(bare, "chez-srfi", "^1.0", "depends")).toBe(`(akku-package ("app" "0.1.0")\n  (synopsis "An app")\n  (depends ("chez-srfi" "^1.0")))\n`);
    expect(addAkkuPackage("(define x 1)", "chez-srfi", "^1.0", "depends")).toBeNull();
  });

  it("removes a package from either form", () => {
    expect(removeAkkuPackage(MANIFEST, "chez-srfi")).toContain(`(depends ((arvyy interface) "^1.0.0"))`);
    expect(removeAkkuPackage(MANIFEST, "(arvyy interface)")).toContain(`(depends ("chez-srfi" "^0.0.0-akku"))`);
    expect(removeAkkuPackage(MANIFEST, "chibi-test")).toContain(`(depends/dev))`);
  });
});
