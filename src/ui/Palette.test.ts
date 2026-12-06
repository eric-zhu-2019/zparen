import { describe, expect, it } from "vitest";
import type { ProjectLanguage } from "../protocol/ProjectLanguage";
import { set } from "../store";
import { commands } from "./Palette";

const open = (language: ProjectLanguage) =>
  set({ status: { session: { state: "ready", pid: 1, version: "", image: false }, project: { root: "/p", name: "p", language, managers: [] } } });

const labels = () => commands(() => {}).map((c) => c.label);

/** Commands for packages, systems, dependencies, threads, the inspector, trace, profile, and the Lisp course. */
const COMMON_LISP_ONLY = [
  "Show Packages",
  "Rescan Systems",
  "Install Dependencies",
  "New REPL in Its Own Thread",
  "Toggle Inspector",
  "Show Traced Calls",
  "Start Profiling Every Thread",
  "Toggle Learn Lisp",
  "Continue Lisp Course",
  "New Lisp Course Project…",
];

describe("the command palette", () => {
  it("lists every Common Lisp command in a Common Lisp project", () => {
    open("common-lisp");
    expect(labels()).toEqual(expect.arrayContaining(COMMON_LISP_ONLY));
  });

  it("lists no Common Lisp-only command in a Chez project, and still lists the rest", () => {
    open("chez");
    const shown = labels();
    expect(shown.filter((l) => COMMON_LISP_ONLY.includes(l))).toEqual([]);
    expect(shown).toEqual(expect.arrayContaining(["Restart Lisp", "Clear REPL", "Toggle Documentation", "Close Project"]));
  });
});
