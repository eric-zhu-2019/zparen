# Racket and Chez Scheme in ZParen plan

ZParen edits and runs only Common Lisp today. This program adds Chez Scheme and Racket, so a person can open a Scheme or Racket project, edit it with the same structural editor, and evaluate, complete, describe, and debug code in it.

The rule the program enforces is that every Common Lisp behavior stays the same. Each step either changes no behavior or adds behavior only for the new languages.

The steps, in order, are L1 the language table, L2 the syntax for every reader, L3 Scheme syntax, L4 the session transport, L5 the Chez server, L6 the Chez UI, L7 the Racket server, L8 Racket and Chez projects, and L9 the docs and the runtime settings.

## How to read this

One box is one unit of work. Every box names the evidence that checks it. A nested box is a sub-step of the box above it. Check a box only when its evidence exists, a file, a log line, a screenshot, a test run, or a SHA. The body is a how-to. The appendices explain and record.

The program runs `~/.claude/skills/poteto-mode/playbooks/autonomous-run.md` in one local session. Each step is one commit on the local branch `multi-language`, verified before the next step starts. The operator decides every push, PR, and merge. Each PR targets `main` and none is stacked on another.

Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

This plan adapts the multi-phase template to one local agent. There are no cloud VMs, so each step names the live lanes that run on this Mac. Appendix C lists that as a risk.

## Program checklist

### Arm the program

- [ ] State the plan to the operator and start with step L1, as the operator asked on 2026-12-06.
- [ ] Read these before each step.
  - [ ] `~/.claude/skills/poteto-mode/playbooks/autonomous-run.md`
  - [ ] `~/.claude/skills/poteto-mode/playbooks/opening-a-pr.md`
  - [ ] `docs/architecture.md` and this plan
- [ ] Log each step's result as a row in the decision log `decisions.tsv` in the session scratchpad.
- [ ] On the operator's hold, stop at the end of the current step and report.

### Spawn owners

- [ ] One agent owns every step. It may hand a read-only exploration or a second-opinion review to a subagent.
- [ ] Follow this order. Each step starts only after the previous one is verified.
  - [ ] L1, then L2, then L3. These touch only `src/`.
  - [ ] L4 after L3. L4 touches only `crates/zparen-core/src/` and `src-tauri/`.
  - [ ] L5 after L4, L6 after L5, L7 after L6, L8 after L7, and L9 last.
- [ ] Hold the review gate. L3, L6, L7, L8, and L9 change what a person sees. The operator tries them in the app before they merge.

### PR mechanics, for every PR

- [ ] Write commit and PR text in the ASD-STE100 style, short, with no attribution line.
- [ ] Run `npx tsc --noEmit`, `npx vitest run`, and the `cargo test` targets that the step touches before each commit.
- [ ] Reread the diff before each commit and remove comments that only narrate.
- [ ] Ask the operator before each push. Each PR targets `main`.

### Verdict and merge, for every PR

- [ ] A step is verified only when its unit, live, and perf boxes are checked with evidence.
- [ ] Before the operator merges a PR, give a second-opinion review of the diff to a subagent that reads the code, not this plan.
- [ ] The operator merges. Rebase the next PR onto `main` after each merge.

### Boot recipe, for every live lane

- [ ] Start the development server with `cargo run -p zparen-dev` and the web UI with `npm run dev`, or build the app with `npm run tauri build -- --debug`.
- [ ] Drive the web UI with Playwright (`npx playwright test`) and the native app with System Events.
- [ ] Save every screenshot to the scratchpad under `live/<step>/<slug>.png`.

## Map each file to a language (L1)

**Depends on.** None.

**Files.**

- [ ] Create `src/language.ts`.
- [ ] Edit `src/ui/Sidebar.tsx`, `src/followPackage.ts`, `src/ui/Chat.tsx`, and `src/ui/MarkdownPreview.tsx`.

**Build.**

- [ ] Add the `LANGUAGES` table and `languageOf(path)`. Appendix E gives the shape.
- [ ] Replace the regexes that ask which language a file or a code fence is with `languageOf` and `fenceLanguage`. Keep `isLispSource` in `actions.ts`, which means the files a CL session compiles.

**You see.**

- [ ] No change for Common Lisp and Coalton files.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `src/language.test.ts` checks that every extension the old regexes matched maps to the same language as before. Run `npx vitest run`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Two lanes on this Mac.

- [ ] Lane 1. Regression lane against trunk. Run the full Playwright suite at trunk and at the head. Pass when both pass the same tests.
- [ ] Lane 2. Open a `.lisp`, an `.asd`, and a `.coal` file. Save `files.png`. Pass when each shows the same sidebar icon and REPL package as trunk.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. None. `languageOf` is one map lookup.
- [ ] Probe. Skip.
- [ ] Baseline. Skip.
- [ ] Rule. Skip.

**Review gate.** None. L1 is not review-gated.

**Merge.**

- [ ] Second-opinion review done.
- [ ] Rebased onto `main`.
- [ ] The operator merges.

## Pass each file's syntax to every reader (L2)

**Depends on.** L1.

**Files.**

- [ ] Edit `src/lisp/tree.ts` and `src/lisp/forms.ts`.
- [ ] Edit the 23 modules that call them. `npx tsc --noEmit` lists every call site.
- [ ] Create `src/editor/syntax.ts`. Edit `src/editor/setup.ts` and `src/editor/Editor.tsx`.

**Build.**

- [ ] Add a required `syntax` parameter to `parse`, `parseRange`, and the `forms.ts` scanner functions. Let `npx tsc --noEmit` find every caller.
- [ ] Pass the file's language to `editorExtensions`. Give the editor a facet that holds the file's syntax, and read it at each editor call site.
- [ ] Pass the Common Lisp syntax at every other call site.

**You see.**

- [ ] No change. Common Lisp files highlight, indent, and edit as before.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] The existing tests pass unchanged except for the new argument. Run `npx vitest run`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Three lanes on this Mac.

- [ ] Lane 1. Regression lane against trunk. Run the full Playwright suite at trunk and at the head. Pass when both pass the same tests.
- [ ] Lane 2. Open `resources/lisp/zparen.lisp` in the app and reindent the whole file. Save `reindent.png`. Pass when the file has no diff.
- [ ] Lane 3. Slurp, barf, and raise forms in a CL file. Save `structural.png`. Pass when the text matches trunk.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. The time to parse `resources/lisp/zparen.lisp` and to compute `packageAt` and indentation for every line.
- [ ] Probe. A vitest bench file that runs both, run at trunk and at the head, interleaved, five times each.
- [ ] Baseline. Record the trunk median first.
- [ ] Rule. The head median must stay within 10% of trunk.

**Review gate.** None. L2 is not review-gated.

**Merge.**

- [ ] Second-opinion review done.
- [ ] Rebased onto `main`.
- [ ] The operator merges.

## Read and edit Scheme and Racket syntax (L3)

**Depends on.** L2.

**Files.**

- [ ] Edit `src/lisp/tree.ts`, `src/editor/lispSyntax.ts`, `src/editor/parinfer.ts`, `src/editor/structural.ts`, and `src/editor/indent.ts`.
- [ ] Create `src/editor/indent.scheme.ts`.

**Build.**

- [ ] Give the reader a `Syntax` value from the language table. Scheme reads `[ ]` as a list, `#;` as a datum comment, `#t`, `#f`, `#true`, and `#false` as constants, and keeps the case of names.
- [ ] Pass the Scheme options to parinfer.
- [ ] Close a list with the bracket that opened it when slurping and barfing.
- [ ] Add a Scheme indent table and select it by language.

**You see.**

- [ ] A `.rkt`, `.scm`, `.ss`, `.sls`, or `.sld` file highlights `[ ]` with rainbow depth, comments out a whole form after `#;`, and indents `define`, `let`, named `let`, `syntax-rules`, and `match` the way Racket's own editor does.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `src/lisp/tree.test.ts` gains Scheme reader cases. `src/editor/indent.scheme.test.ts` checks a fixture indented by DrRacket. Run `npx vitest run`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Four lanes on this Mac.

- [ ] Lane 1. Regression lane against trunk. Run the full Playwright suite at trunk and at the head. Trunk has no Scheme syntax, so gate the new e2e test that opens a `.rkt` file. Pass when every trunk test still passes and the new test passes.
- [ ] Lane 2. Open a `.rkt` file with `[ ]` and `#;`. Save `racket-syntax.png`. Pass when brackets color by depth and the `#;` form is dimmed.
- [ ] Lane 3. Type a `cond` with `[ ]` clauses and slurp into one. Save `scheme-edit.png`. Pass when the bracket that closes the clause is `]`.
- [ ] Lane 4. Reindent a Chez library file. Save `scheme-indent.png`. Pass when it matches the fixture.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. The L2 bench on a CL file, plus the same bench on a 2,000-line Scheme file.
- [ ] Probe. The L2 bench, run at trunk and at the head, interleaved.
- [ ] Baseline. Record the trunk median for the CL file first.
- [ ] Rule. The CL median must stay within 10% of trunk. The Scheme file must parse in under twice the CL time per line.

**Review gate.** The operator reviews before merge.

- [ ] Post the lane 2, 3, and 4 screenshots in chat.
- [ ] Stop at merge-ready. Wait for the operator's merge.

**Merge.**

- [ ] Second-opinion review done.
- [ ] Rebased onto `main`.
- [ ] The operator merges.

## Start a session over any transport (L4)

**Depends on.** L3.

**Files.**

- [x] Edit `crates/zparen-core/src/swank.rs` and `project.rs`.
- [x] Regenerate `src/protocol/Project.ts` and add `src/protocol/ProjectLanguage.ts`.

**Build.**

- [x] Let `Connection` run over any byte stream, not only a TCP socket. SBCL still uses TCP.
- [x] Add `language` to `Project`, found by `Project::detect`. Appendix E gives the rule.

`Runtime` moved to L5. With one value it changes no behavior, and L5 is its first user.

**You see.**

- [ ] No change for Common Lisp projects. The project status shows the same values as before.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `crates/zparen-core/src/swank.rs` gains a test that runs a `Connection` over an in-memory pipe. `project.rs` gains detection cases. Run `cargo test -p zparen-core`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Two lanes on this Mac.

- [ ] Lane 1. Regression lane against trunk. Run `scripts/verify.sh` at trunk and at the head. Pass when both pass.
- [ ] Lane 2. Build the app, open a CL project, run, debug an error, and restart Lisp. Save `cl-session.png`. Pass when each works as on trunk.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. The time from `StartSession` to `Ready` for a CL project.
- [ ] Probe. Time `cargo test -p zparen-core --test session` start-up, five runs each at trunk and at the head, interleaved.
- [ ] Baseline. Record the trunk median first.
- [ ] Rule. The head median must stay within 5% of trunk.

**Review gate.** None. L4 is not review-gated.

**Merge.**

- [ ] Second-opinion review done.
- [ ] Rebased onto `main`.
- [ ] The operator merges.

## Evaluate and debug Chez Scheme (L5)

**Depends on.** L4.

**Files.**

- [x] Create `resources/scheme/chez/zparen.ss`.
- [x] Edit `crates/zparen-core/src/session.rs`, `workbench.rs`, and `src-tauri/tauri.conf.json`.
- [x] Create `crates/zparen-core/tests/chez.rs`.

**Build.**

- [x] Write the Chez server. It speaks the Swank subset in Appendix E over stdin and stdout.
- [x] Add `Runtime` to the session start, with `Sbcl` and `Chez`. Chez finds `chez`, `chezscheme`, or `scheme` on the path or in the usual install folders, or `$ZPAREN_CHEZ`. A setting for the path comes in L9.
- [x] Send Chez errors as `:debug` events with frames, one `Abort` restart, frame locals, and evaluation in a frame.

The frames do not come from the continuation inspector. Chez keeps no frame for a tail call and no dead variable, so `(f 5)` with `(define (f x) (car x))` shows no `f` and no `x`, even at `debug-level` 3. With debug code on, the server's `define` records each call's name and arguments as a continuation attachment, as Racket CS does for errortrace. A tail call replaces the caller's attachment, so loops still run in constant space. Locals are a procedure's arguments, not its `let` variables. Procedures in a `library` form use Chez's own `define` and show no frame. A top-level `import` of `(rnrs)` or `(chezscheme)` brings back their `define`, so the server puts its own back after each import, unless the import brought a different `define`. Chez before version 10 has no continuation attachments, so it runs without frames.

With threads, a reader thread takes messages as they come. `:emacs-interrupt` sets a flag that a timer interrupt checks, so Interrupt stops a running evaluation and opens the debugger at `Interrupted`. A reply larger than Swank's 16 MB limit becomes `(:abort ...)` with the reason.

`swank-macroexpand-1` returns the full expansion, because Chez has no one-step expander. The REPL does not read standard input, and output reaches the REPL in 4,096-character chunks or when the request ends.

**You see.**

- [ ] In a Chez project, the REPL evaluates forms, prints output, completes names, shows argument lists, describes procedures, expands macros, and opens the debugger on an error with frames and their variables.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] `crates/zparen-core/tests/chez.rs` runs each request in Appendix E against a real Chez and checks the reply. It skips when Chez is not installed. Run `cargo test -p zparen-core --test chez`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Three lanes on this Mac.

- [ ] Lane 1. Regression lane against trunk. Trunk has no Chez support, so run `scripts/verify.sh` at trunk and at the head for CL and gate the new Chez test. Pass when both pass.
- [ ] Lane 2. Through the MCP `eval` tool, evaluate `(define (f x) (car x))` and `(f 5)` in a Chez project. Pass when the reply names the error and frame `f` with `x = 5`.
- [ ] Lane 3. Evaluate a form that prints 10,000 lines. Pass when every line arrives and the session still answers.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. The time from `StartSession` to `Ready` for a Chez project, and the round trip of `(+ 1 2)`.
- [ ] Probe. Time both in `tests/chez.rs`, five runs.
- [ ] Baseline. Trunk has no Chez session. Record the CL values from L4 for comparison.
- [ ] Rule. Chez must reach `Ready` in under 1 second and answer `(+ 1 2)` in under 20 ms.

**Review gate.** None. L5 adds no screen. L6 shows it.

**Merge.**

- [ ] Second-opinion review done.
- [ ] Rebased onto `main`.
- [ ] The operator merges.

## Show only what a Chez project supports (L6)

**Depends on.** L5.

**Files.**

- [ ] Edit `src/ui/Panels.tsx`, `src/ui/Sidebar.tsx`, `src/ui/Chrome.tsx`, `src/ui/Debugger.tsx`, `src/ui/Docs.tsx`, and `src/ui/Palette.tsx`.
- [ ] Edit `crates/zparen-core/src/project.rs` to create a Chez project.
- [ ] Edit `e2e/ide.spec.ts`.

**Build.**

- [ ] Hide each panel, command, and menu item whose feature the project's language lacks. The feature list is in the language table.
- [ ] Add Chez Scheme to the New Project dialog. It writes `main.ss` and a library file.
- [ ] Show the Chez prompt name in place of the package selector.

**You see.**

- [ ] A Chez project shows the REPL, editor, debugger, and docs. It hides packages, ASDF systems, dependencies, the HyperSpec, threads, trace, profile, and the startup image.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] A vitest case checks that the palette lists no CL-only command for a Chez project. Run `npx vitest run`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Four lanes on this Mac.

- [ ] Lane 1. Regression lane against trunk. Run the full Playwright suite at trunk and at the head. Gate the new Chez e2e test. Pass when every trunk test still passes and the new one passes.
- [ ] Lane 2. Create a Chez project from the New Project dialog. Save `chez-new.png`. Pass when the REPL is ready and the files open.
- [ ] Lane 3. Evaluate an error in the editor. Save `chez-debug.png`. Pass when the debugger shows frames and **Abort** returns to the REPL.
- [ ] Lane 4. Open the palette and the sidebar in a Chez project. Save `chez-ui.png`. Pass when no CL-only item shows.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [ ] Metric. The time from opening a Chez project to a ready REPL in the app.
- [ ] Probe. The new e2e test records it, five runs.
- [ ] Baseline. The same probe on a new CL project at trunk.
- [ ] Rule. Chez must not be slower than CL.

**Review gate.** The operator reviews before merge.

- [ ] Post the lane 2, 3, and 4 screenshots in chat.
- [ ] Stop at merge-ready. Wait for the operator's merge.

**Merge.**

- [ ] Second-opinion review done.
- [ ] Rebased onto `main`.
- [ ] The operator merges.

## Evaluate and debug Racket (L7)

**Depends on.** L6.

**Files.**

- [x] Create `resources/scheme/racket/zparen.rkt`.
- [x] Edit `crates/zparen-core/src/session.rs`, `workbench.rs`, and `src-tauri/tauri.conf.json`.
- [x] Create `crates/zparen-core/tests/racket.rs`.
- [x] Edit `e2e/ide.spec.ts`.

**Build.**

- [x] Write the Racket server with the same Swank subset as Chez. It evaluates in the namespace of the file's module.
- [x] Add `Runtime::Racket`. It finds `racket` on the path or in the usual install folders, or `$ZPAREN_RACKET`. A setting for the path comes in L9.
- [x] Add Racket to the New Project dialog. It writes `info.rkt` and `main.rkt`.

Loading a module file (Compile and Load File) runs it, and its `main` submodule, in a fresh namespace, and the REPL then evaluates in that module, so its private definitions answer. A form from a Racket file evaluates in that file's module. The editor sends the file's path as the request's package, and the server loads the module first when it is not loaded yet. Modules load with `compile-enforce-module-constants` off, so a definition can change from the editor.

Racket CS without errortrace gives an error's context only as the module's top level and a line, even with inlining off. The debugger shows the message, the exception type, and that context. Frame locals are empty, and evaluation in a frame runs in the request's module. A full Racket install has errortrace, which the server does not use yet. A procedure with keywords, such as `sort`, is bound as syntax, so the server evaluates its name to find the procedure for argument lists. A reader thread passes `:emacs-interrupt` to the evaluation as a break.

**You see.**

- [x] In a Racket project, the REPL evaluates in the current file's module, completes names, shows arity and keywords, describes bindings, and shows the error message and context on an error.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] `crates/zparen-core/tests/racket.rs` runs each request in Appendix E against a real Racket. It skips when Racket is not installed. Run `cargo test -p zparen-core --test racket`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Three lanes on this Mac.

- [x] Lane 1. Regression lane against trunk. Run the full Playwright suite at trunk and at the head. Gate the new Racket e2e test. Pass when every trunk test still passes and the new one passes.
- [x] Lane 2. Create a Racket project, define a private function in `main.rkt`, and call it from the REPL. Save `racket-eval.png`. Pass when the REPL returns its value.
- [x] Lane 3. Raise an error. Save `racket-error.png`. Pass when the debugger shows the message and **Abort** returns to the REPL.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. The time from `StartSession` to `Ready` for a Racket project.
- [x] Probe. Time it in `tests/racket.rs`, five runs.
- [ ] Baseline. Trunk has no Racket session. Record the CL value from L4.
- [x] Rule. Racket must reach `Ready` in under 3 seconds with a compiled project. Measured: 164 ms median of 5 session starts, and 324 ms from Create to a ready REPL in the e2e test. `(+ 1 2)` answers in 0.86 ms.

**Review gate.** The operator reviews before merge.

- [ ] Post the lane 2 and 3 screenshots in chat.
- [ ] Stop at merge-ready. Wait for the operator's merge.

**Merge.**

- [ ] Second-opinion review done.
- [ ] Rebased onto `main`.
- [ ] The operator merges.

## Manage Racket and Chez projects (L8)

**Depends on.** L7.

A Common Lisp project in ZParen is an ASDF system with dependencies and tests. Racket has the same parts under other names. Chez has no project file, so a Chez project is its folder of libraries, with Akku as the optional package manager.

| Common Lisp | Racket | Chez Scheme |
|---|---|---|
| `.asd` system | `info.rkt` package: `collection`, `deps`, `build-deps` | The folder. `Akku.manifest` when Akku manages it. |
| Quicklisp or ocicl | `raco pkg install` from pkgs.racket-lang.org | `akku install` into `.akku/lib` |
| Load the system | `require` by path or collection, compiled to `compiled/` | `import` of R6RS libraries found through `library-directories` |
| Test system | `rackunit` tests in `(module+ test …)` | No standard. Out of scope. |

**Files.**

- [x] Edit `crates/zparen-core/src/project.rs`. Add `DepManager::RacketPkg` and `DepManager::Akku`, found by `Project::detect`.
- [x] Edit `resources/scheme/racket/zparen.rkt` and `resources/scheme/chez/zparen.ss`.
- [x] Edit `src/language.ts` and `src/store.ts`, so a project's features come from its language and its managers.
- [x] Edit `crates/zparen-core/tests/racket.rs`, `crates/zparen-core/tests/chez.rs`, and `e2e/ide.spec.ts`.

**Build.**

- [x] Racket dependencies. Read `deps` and `build-deps` from `info.rkt` with `setup/getinfo` in the Racket server. The Dependencies panel lists them and marks the ones not installed.
  - [x] Install Dependencies runs `raco pkg install --auto --skip-installed` with the missing names. It downloads packages, so it runs only when the person clicks it.
- [x] Racket tests. Run Tests runs each project module's `test` submodule in the server and shows the passes and failures in the Tests panel. `raco test` is not in the minimal install, so the server runs the submodules itself.
- [x] Racket compiling. Load modules through the compilation manager (`compiler/cm`, in the base install), so a module that did not change loads from `compiled/` next time.
- [x] Chez libraries. Start Chez with the project folder, and its `src/` and `lib/` folders when they exist, in `library-directories`. With Akku, add `.akku/lib` as well.
- [x] Chez with Akku. When `Akku.manifest` exists, the Dependencies panel lists its dependencies, and Install Dependencies runs `akku install`. Without Akku installed, the panel names the install command.
- [x] Features. Racket gains `dependencies` and `tests`. Chez gains `dependencies` only in an Akku project. Common Lisp keeps every feature.

**You see.**

- [x] In a Racket project, the Dependencies panel lists the packages from `info.rkt`, Install Dependencies installs the missing ones, and Run Tests shows the `rackunit` results.
- [x] In a Chez project, `main.ss` imports a library from `src/`. In an Akku project, the Dependencies panel lists the manifest's packages.

Install Dependencies for Racket runs `resources/scheme/racket/install-deps.rkt`, which reads `info.rkt` and passes only the missing packages to `raco pkg install`. Racket's default scope decides where they go. The Packages panel for Racket and Akku lists the manifest's packages and installs the missing ones. A person changes the list in the file itself.

Rackunit results come from `current-test-case-around`, so each `test-case` is one row with its failure text. Checks outside a `test-case` are one row per module. Suites run with `run-tests` from `rackunit/text-ui` are not seen one by one. A module that fails to load shows as a failed row with the error.

The Akku part is built from the manifest's `depends` and `depends/dev` forms and the `.akku/lib` folder, and is not checked against a real Akku. Akku's manual was not reachable, and Akku is not installed on this Mac. Without Akku, Install Dependencies says to install it from https://akkuscm.org.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] `project.rs` tests find `RacketPkg` from `info.rkt` and `Akku` from `Akku.manifest`, and leave both out of Common Lisp projects.
- [x] `tests/racket.rs` reads the dependencies of a test `info.rkt`, runs a `test` submodule with a pass and a failure, and loads a module the second time from `compiled/`.
- [x] `tests/chez.rs` imports a library from `src/` and from `.akku/lib`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Three lanes on this Mac.

- [x] Lane 1. Regression lane against trunk. Run the full Playwright suite. Pass when every earlier test still passes and the new ones pass.
- [x] Lane 2. Create a Racket project, add `rackunit-lib` to `build-deps`, and open the Dependencies panel. Save `racket-deps.png`. Pass when it lists `rackunit-lib` as not installed. Installing it downloads a package, so ask the operator before this lane installs anything.
- [x] Lane 3. Create a Chez project with a library in `src/`, and load `main.ss`. Save `chez-src.png`. Pass when the REPL runs the imported procedure.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. Time for Compile and Load File on a module that requires `racket`, the first and the second time.
- [x] Probe. Time it in `tests/racket.rs`, five runs.
- [x] Baseline. The L7 load, which compiles in memory each time.
- [x] Rule. The second load is faster than the L7 load. The Racket start stays under 3 seconds. Measured on a module of 400 definitions: 638 ms with compiling, 210 ms from `compiled/`, medians of 5. Racket starts in 213 ms.

**Review gate.** The operator reviews before merge.

- [ ] Post the lane 2 and 3 screenshots in chat.
- [ ] Stop at merge-ready. Wait for the operator's merge.

**Merge.**

- [ ] Second-opinion review done.
- [ ] Rebased onto `main`.
- [ ] The operator merges.

## Document the languages and their runtime settings (L9)

**Depends on.** L8.

**Files.**

- [x] Edit `docs/editing.md`, `docs/projects.md`, `docs/run-and-debug.md`, and `docs/getting-started.md`.
- [x] Edit `src/ui/Settings.tsx`.

**Build.**

- [x] Add a Chez path and a Racket path to the Lisp settings, with the path found on start shown as a hint.
- [x] Document what each language supports and how to install Chez and Racket.
- [x] Document how ZParen manages a Racket package and a Chez project from L8.

The user guide is `docs/scheme.md`, and the four pages above point to it. The status pill, the status bar and the session banner name the program, such as **Racket running** or **Chez did not start.** Common Lisp keeps **Lisp**. A Chez or Racket file gets the live read check when its language runs the open project. A Scheme project opens even when its program does not start, and the banner says what to install and where to set the path. A Common Lisp project still fails to open when SBCL does not start.

**You see.**

- [x] Settings show the two paths. A missing runtime shows a message that names the install command.

**Verify, unit.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] A Rust test starts a Chez session with a path from the settings. Run `cargo test -p zparen-core --test chez`.

**Verify, live.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Two lanes on this Mac.

- [x] Lane 1. Regression lane against trunk. Run the full Playwright suite and every `cargo test` target. Pass when every earlier test still passes and the new ones pass.
- [x] Lane 2. Set a wrong Racket path and open a Racket project. Save `racket-missing.png`. Pass when the message names the setting and the install command.

**Verify, perf.** Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked.

- [x] Metric. None. L9 changes settings and docs only.
- [x] Probe. Skip.
- [x] Baseline. Skip.
- [x] Rule. Skip.

**Review gate.** The operator reviews before merge.

- [ ] Post the lane 2 screenshot and the Settings screenshot in chat.
- [ ] Stop at merge-ready. Wait for the operator's merge.

**Merge.**

- [ ] Second-opinion review done.
- [ ] Rebased onto `main`.
- [ ] The operator merges.

## Close the program

- [ ] Every box above is checked with its evidence.
- [ ] Reply to the operator with the exit condition, the steps landed, what was dropped, and the final state.

## Appendix A. Prototype evidence

A Chez server that speaks a subset of Swank works end to end. The prototype is `server.ss` in the session scratchpad under `proto/`. It read three framed `:emacs-rex` messages from stdin and wrote these replies.

```
00001C(:return (:ok ("hi" "3")) 1)
000030(:debug 1 1 ("5 is not a pair" "" ()) () () (2))00001C(:return (:abort "error") 2)
000022(:return (:abort "unsupported") 3)
```

Racket reads the same messages with its default reader. Chez frames with source locations and variables came from `condition-continuation` and `inspect/object` after compiling with `generate-inspector-information`. The research notes are in the scratchpad under `scheme-research/`.

Racket error context without errortrace is coarse, as L7 confirmed. Interrupting a running Chez or Racket evaluation over stdio works, with a reader thread in each server.

## Appendix B. Alternatives rejected

**Speak Geiser's protocol.** Geiser finds the end of a reply by matching the REPL prompt. It has no request IDs and no debugger frames, and user output mixes with replies. ZParen sends many requests at once and needs frames.

**Bundle Racket Mode's back end or r7rs-swank.** Both are GPL-3.0, and ZParen is MIT.

**A `Backend` enum around `Session` in step 1.** With servers that speak Swank, there is one connection type, so the wrapper adds a layer and removes no branch. A `Runtime` value on the start-up path is enough.

**Rewrite `forms.ts` on top of the `tree.ts` reader.** The two readers differ on purpose in small ways, such as `#+(feature)` and `#(`. A rewrite risks CL behavior changes and adds nothing a person can see. L2 passes the syntax to both instead.

**Split `Op` into generic and CL-only requests.** It changes the generated TypeScript protocol for no user gain. A Scheme server answers a CL-only request with `:abort`, and the UI hides the commands that send them.

**Bundle Chez and Racket in the app now.** Chez is 5.4 MB and relocates well, so it can ship later. A copied Racket recompiles everything on each start unless its compiled tree is rebuilt for the new path, so it needs its own install step. L9 uses the runtimes on the path first.

## Appendix C. Risks

- **The shared reader.** L2 and L3 change the reader that every editor feature uses. The regression lanes run the full e2e suite, and the perf bench guards parse time.
- **Debugger shape.** The UI expects SBCL restarts. Chez and Racket offer only Abort. L6 watches that the debugger still reads well with one restart.
- **Output over stdio.** The Scheme servers send output as `:write-string` messages. A program that writes to the real stdout file descriptor would corrupt the stream. L5 binds `current-output-port` and `current-error-port`, and lane 3 checks heavy output.
- **Interrupt.** Swank interrupts a thread by message. The Scheme servers may need a signal instead. L5 tests it.
- **No cloud lanes.** Live lanes run on this Mac, one after another. That gives fewer lanes than the template asks for.
- **Racket install.** Homebrew installs `minimal-racket`, which has no docs and no errortrace. L7 must work with it and say what the full install adds.

## Appendix D. Links and reading list

- `docs/architecture.md`, before L4.
- `crates/zparen-core/src/ops.rs` lines 520 to 690, the request to Swank call table.
- `crates/zparen-core/src/swank.rs`, the framing and the `:debug` event parser.
- `resources/lisp/zparen.lisp`, the functions that the Scheme servers mirror.
- Chez Scheme User's Guide, the inspector chapter, before L5.
- The decision log `decisions.tsv` in the session scratchpad.

## Appendix E. Reference. The design

### The language table

`src/language.ts` holds one entry per language. Every place that asks "what kind of file is this" or "does this project support X" reads it.

```ts
type LanguageId = "common-lisp" | "coalton" | "chez" | "racket";

interface Language {
	id: LanguageId;
	name: string;
	extensions: string[];
	fences: string[];
	syntax: Syntax;
	indent: Record<string, Spec>;
	definers: RegExp;
	features: ReadonlySet<Feature>;
}

interface Syntax {
	squareBrackets: boolean;
	datumComments: boolean;
	featureExpressions: boolean;
	verticalBarSymbols: boolean;
	foldCase: boolean;
}

type Feature =
	| "packages" | "systems" | "dependencies" | "hyperspec" | "threads"
	| "restarts" | "inspector" | "trace" | "profile" | "disassemble"
	| "macrostep" | "tests" | "image" | "rename" | "learn" | "plugins";
```

Common Lisp and Coalton have every feature. Chez has `macrostep`, and Racket has `macrostep` and `tests`. Their REPL, completion, argument lists, describe, macroexpand, and debugger frames work without a feature flag, because every language has them.

### The project language

`Project` gains `language: ProjectLanguage`, which is `CommonLisp`, `Chez`, or `Racket`. `Project::detect` applies these rules in order.

1. If the root or `src/` holds an `.asd`, `.lisp`, `.lsp`, or `.cl` file, or the root holds a `qlfile` or `ocicl.csv`, the language is `CommonLisp`.
2. Otherwise, if the root or `src/` holds `info.rkt` or `.rkt` files, the language is `Racket`.
3. Otherwise, if the root or `src/` holds `.ss`, `.sls`, `.scm`, or `.sld` files, the language is `Chez`.
4. Otherwise the language is `CommonLisp`, as today.

### The Swank subset

The Scheme servers read and write Swank messages, a 6-digit hex byte length followed by one s-expression in UTF-8. They answer these calls from `ops.rs` and reply `(:return (:abort "unsupported") id)` to every other call.

| Swank call | Request | Chez | Racket |
|---|---|---|---|
| `swank-repl:listener-eval` | `ReplEval` | yes | yes |
| `swank:eval-and-grab-output` | `Eval` | yes | yes |
| `swank:compile-string-for-emacs` | `CompileForm` | yes, as eval | yes, as eval |
| `swank:compile-file-for-emacs` | `CompileFile` | yes, as load | yes, as load |
| `swank:load-file` | `LoadFile` | yes | yes |
| `zparen::completions` | `Complete` | yes | yes |
| `swank:autodoc` | `Autodoc` | yes | yes |
| `swank:documentation-symbol` | `Describe` | yes | yes |
| `swank:find-definitions-for-emacs` | `FindDefinitions` | yes, with source info | yes |
| `swank:swank-macroexpand-1` and `-all` | `Macroexpand` | yes | yes |
| `swank-macrostep:macrostep-expand-1` | `Macrostep` | yes, by the macro's transformer | yes, by `expand-once` |
| `swank:backtrace` | `Backtrace` | yes | context only |
| `swank:frame-locals-and-catch-tags` | `FrameLocals` | yes | empty |
| `zparen::eval-in-frame-quietly` | `EvalInFrame` | yes | in the module |
| `swank:invoke-nth-restart-for-emacs` | `InvokeRestart` | Abort only | Abort only |
| `zparen::check-text` | `CheckText` | yes, read errors | yes, read errors |
| `zparen::classify-symbols` | `ClassifySymbols` | yes | yes |
| `zparen::languages` | `ListLanguages` | no | yes, the `#lang` languages |
| `swank:apropos-list-for-emacs` | `Apropos` | yes | yes, in the module |
| `zparen::doc-modules` | `ManualPages` (workbench) | no | yes, where a name comes from |
| `:emacs-interrupt` (a message, not a call) | `Interrupt` | yes, with threads | yes |

Output reaches the UI as `(:write-string text)`. When Racket moves the REPL into a module, it sends `(:new-package path path)` with the module's full path, which the prompt shows from the project folder. An error sends `(:debug thread level (message type ()) (("ABORT" "Return to the REPL")) frames (ids))`, the shape `swank.rs` parses for SBCL.
