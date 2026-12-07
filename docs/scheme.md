# Chez Scheme and Racket

ZParen edits and runs Chez Scheme and Racket projects as well as Common Lisp.
The editor is the same. A Scheme project runs on its own program, not on SBCL,
so it has fewer tools than a Common Lisp project.

## Install

ZParen does not include Chez Scheme or Racket. Install the one you need:

| Language | macOS | Linux |
| --- | --- | --- |
| Chez Scheme | `brew install chezscheme` | `sudo apt install chezscheme` |
| Racket | `brew install minimal-racket` | `sudo apt install racket` |

ZParen finds `chez`, `chezscheme`, `scheme` or `racket` on the path and in the
usual install folders. To use another program, set its path in Settings ▸
Lisp ▸ **Chez Scheme** or **Racket**. Under each path, Settings shows the
program in use. When ZParen cannot find the program, it says which command
installs it.

Homebrew's `minimal-racket` has no `rackunit`, no `raco make` and no
`errortrace`. Install a package when a project needs it, for example
`raco pkg install --auto rackunit-lib`. Install Dependencies does this for the
packages in a project's `info.rkt`.

## Projects

ZParen finds a project's language from its files:

1. Common Lisp files, an `.asd` file up to three folders down, a `qlfile` or an
   `ocicl.csv` make a Common Lisp project.
2. Otherwise, `info.rkt` or `.rkt` files in the root or `src/` make a Racket
   project.
3. Otherwise, `.ss`, `.sls`, `.scm` or `.sld` files in the root or `src/` make a
   Chez Scheme project.

**New Project** creates either kind. Choose **Chez Scheme** or **Racket** in
the **Language** row.

- A Chez Scheme project has the program `main.ss`, the library `(NAME)` in
  `src/NAME.sls`, a test script `tests/run.ss`, a `Makefile`, a `README.md` and
  a `.gitignore`. `make run` runs the program, and `make test` runs the tests.
- A Racket project is a package. It has `main.rkt` with a `main` submodule,
  `info.rkt`, a rackunit test in `tests/main-test.rkt`, a `README.md` and a
  `.gitignore`. `racket main.rkt` runs it, and ⌘U or `raco test tests` runs the
  tests.

### Racket packages

A Racket project with `info.rkt` is a package. The **Packages** tab lists the
packages in its `deps` and `build-deps` and shows which ones are installed.
**Install** installs the missing ones with `raco pkg install`, and it downloads
them from the Racket package catalog. To add or remove a package, edit
`info.rkt`, then choose **Refresh**.

⌘U runs the `test` submodule of each module in the project, such as
`(module+ test …)`. The Tests panel shows each `rackunit` `test-case` with its
failure, and one row for the checks outside a `test-case`. Tests that
`run-tests` from `rackunit/text-ui` runs show as their module only.

Racket compiles each module into a `compiled/` folder beside it, so a module
that did not change loads faster next time.

### Chez Scheme libraries

Chez Scheme has no project file. It finds libraries in the project folder, in
`src/` and `lib/`, and in `.akku/lib`. A library `(shapes)` in
`src/shapes.sls` imports as `(import (shapes))`.

A project with an `Akku.manifest` uses [Akku](https://akkuscm.org). The
**Packages** tab lists the packages in its `depends` and `depends/dev` forms,
and **Install** runs `akku install`. ZParen's tests use a hand-made Akku project, not a
real Akku.

## Edit

`.ss`, `.sls`, `.scm`, `.sld` and `.rkt` files use Scheme syntax:

- `[` and `]` are parentheses, with the same colors and structural editing.
- `#;` comments out the next form.
- `define`, `let`, named `let`, `syntax-rules` and `match` indent the way
  Racket's editor indents them.
- Case matters in names, so `Foo` and `foo` are two names.

## Run and debug

The REPL prompt is `chez>` or `racket>`, and the status bar names the program
and its version. These work as in Common Lisp:

- Evaluate a form (⌘↩), compile and load the file (⌘B), and the REPL.
- Completion, argument lists, describe, go to definition, macro expansion,
  checks for read errors, and semantic colors.
- Interrupt (Ctrl-C), which stops a running evaluation.
- The debugger, with the error and one restart, **Abort**.

Evaluating a definition shows its name, such as `⇒ twice`. A form with no value
shows `⇒ ; No value`.

### Expand macros

⇧⌘M expands the macro form around the cursor one step, under the form, as in
Common Lisp. Each macro inside the expansion is highlighted. Click one to expand
it in place, and **Step back** to undo the step. ⌥⌘M expands the form fully.

- A macro of your own expands once its file is loaded, with ⌘B.
- Core forms are not macros, so they do not step. In Chez these are forms such
  as `let`, `lambda` and `define`, and in Racket forms such as `if` and
  `let-values`.
- Chez has no expander for one step, so ZParen calls the macro's transformer.
  A few Chez macros, such as `define-record-type`, cannot run that way, and say
  so.
- Racket's `let` expands to `let-values`, and `define` is a core form.

Packages, systems, the HyperSpec, threads, trace, profile, the inspector,
startup images and plugins are Common Lisp features, so a Scheme project does
not show them.

### Chez Scheme

The debugger shows each call with its arguments, such as `(f 5)`, and each
frame's arguments as its locals. ZParen gets them by giving `define` a record
of each call. This has some limits:

- A procedure defined inside a `library` form shows no frame.
- Locals are a procedure's arguments, not its `let` variables.
- Chez Scheme before version 10 runs without frames.

Settings ▸ Lisp ▸ **Compile for debugging** turns the record off.

### Racket

⌘B on a module runs it, and its `main` submodule, then puts the REPL inside the
module. Its private definitions answer there. A form you evaluate from a
Racket file runs in that file's module, which loads first when it is not loaded
yet. A definition you evaluate replaces the module's one.

Without `errortrace`, Racket reports where an error happened only as the module
and a line, such as `body of main.rkt`. The debugger shows the error message,
its type, such as `exn:fail:contract`, and that context. Frames have no locals.
