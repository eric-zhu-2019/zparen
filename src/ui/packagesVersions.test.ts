import { describe, expect, it } from "vitest";
import { catalogRelease, versionNumber } from "./Packages";

describe("runtime and catalog versions", () => {
  it("finds the number in what each Lisp says of itself", () => {
    expect(versionNumber("Racket v9.3")).toBe("9.3");
    expect(versionNumber("Chez Scheme Version 10.3.0")).toBe("10.3.0");
    expect(versionNumber("2.5.10")).toBe("2.5.10");
  });

  it("reads the release a catalog is for, and none for the main catalog", () => {
    expect(catalogRelease("https://download.racket-lang.org/releases/8.13/catalog/")).toBe("8.13");
    expect(catalogRelease("https://pkgs.racket-lang.org")).toBeNull();
  });
});
