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

## Your first Racket project

1. Choose **New Project** (⇧⌘N). In the **Language** row, choose **Racket**.
   Give the project a name and create it.
2. Open `main.rkt` and press ⌘B. The module runs, and its `main` submodule
   prints `Hello, world!`. The prompt changes to `main.rkt>`.
3. At the prompt, type `(greet "Racket")`. The REPL is inside `main.rkt`, so
   its definitions answer, also the ones it does not `provide`.
4. Open `tests/main-test.rkt`. Put the cursor in the `(module+ test …)` form
   and press ⌘↩. The prompt changes to `tests/main-test.rkt>`.
5. At the prompt, type `(require "../main.rkt")`. The path is from the
   `tests/` folder, because the REPL is in `tests/main-test.rkt`.
6. Press ⌘U. The Tests panel shows the `greet` test. If `rackunit` is not
   installed, open the **Packages** tab and click **Install** first.
7. Put the cursor on `string-append` in `main.rkt` and press ⇧⌘D. The Docs
   panel shows its page in the Racket docs.
8. On the first line of a file, type `#lang ` to see the languages you can
   use.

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
**Install** installs the missing ones with `raco pkg install`. `raco` downloads
them from the catalogs in Racket's settings, which
`raco pkg config catalogs` lists.

The top of the tab shows the Racket version that runs. Each installed package
shows its own version. Point to the version to see the version `info.rkt`
asks for. A package marked in red with a note under it cannot load, for
example because its compiled files are for another Racket version.

- **Add** searches the [Racket package catalog](https://pkgs.racket-lang.org)
  by name and description. Choose `deps` or `build-deps` at the top, then a
  package. ZParen adds it to that list in `info.rkt` and installs it.
- To remove a package, point to it and click **×**. ZParen removes it from
  `info.rkt`. The package stays installed, because other projects can use it.
- The tree button shows what each package needs, from the `info.rkt` of each
  installed package. Click **›** to open a package. A package that shows
  earlier in the tree says **shown above** and does not open again. A package
  that is not installed shows nothing under it.

Add and Remove change only the list, so the rest of `info.rkt` stays as you
wrote it. You can also edit `info.rkt` yourself, then choose **Refresh**. A
dependency on `racket`, such as `("racket" #:version "8.0")`, names the Racket
version, so the tab shows it as installed and **Install** skips it.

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
and **Install** runs `akku install`. The top of the tab shows the Chez Scheme
version. Each installed package shows the version that `Akku.lock` fixes.
**Add**, **×** and the tree work as in a Racket package:

- **Add** searches the [Akku index](https://akkuscm.org/packages/). Choose
  `depends` or `depends/dev`, then a package. ZParen writes the package with a
  range from its latest version, such as `((srfi 1) "^0.1.3")`, as `akku add`
  does, and runs `akku install`.
- The tree comes from the Akku index, at the latest version of each package,
  so it needs a connection.

## Edit

`.ss`, `.sls`, `.scm`, `.sld` and `.rkt` files use Scheme syntax:

- `[` and `]` are parentheses, with the same colors and structural editing.
- `#;` comments out the next form.
- `define`, `let`, named `let`, `syntax-rules` and `match` indent the way
  Racket's editor indents them.
- Case matters in names, so `Foo` and `foo` are two names.

## Run and debug

The REPL prompt is `chez>` or `racket>`. In Racket it names the module the REPL
is in once one loads. The status bar names the program and its version. These work as in Common Lisp:

- Evaluate a form (⌘↩), compile and load the file (⌘B), and the REPL.
- Completion, argument lists, describe, go to definition, macro expansion,
  checks for read errors, and semantic colors.
- Interrupt (Ctrl-C), which stops a running evaluation.
- The debugger, with the error and one restart, **Abort**.

Evaluating a definition shows its name, such as `⇒ twice`. A form with no value
shows `⇒ ; No value`.

### Documentation

The Docs panel (⇧⌘D) works in a Scheme project as in Common Lisp, with the
Scheme manuals in place of the HyperSpec. Put the cursor on a name and press
⇧⌘D, or type part of a name in **Search names**. The panel shows:

- The name's argument list, and what Chez Scheme or Racket says of it, under
  **Description**.
- The name's page in the manual, from the web. Racket's pages come from
  [docs.racket-lang.org](https://docs.racket-lang.org). Chez Scheme's pages
  come from the
  [Chez Scheme User's Guide](https://cisco.github.io/ChezScheme/csug10.0/) or
  from [The Scheme Programming Language](https://www.scheme.com/tspl4/).

When several Racket modules document a name, the page of the module your code
imports it from shows first. Choose another module from the list above the
page. A name your project defines has no page. **Open in the browser** opens
the page in your browser.

ZParen reads each manual's index the first time you look up a name, and keeps
it until ZParen quits. Racket's index is about 3 MB. Without a connection, the
panel shows the description only.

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

These are Common Lisp features, so a Scheme project does not show them:
packages, systems, the HyperSpec, threads, trace, profile, the inspector,
disassembly, rename (F2), startup images, plugins and the Learn Lisp course.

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

The prompt names the module the REPL is in, such as `main.rkt>` or
`tests/main-test.rkt>`. Before a module loads, it is `racket>`. A relative path
in a `require` at the REPL is from that module's folder.

After `#lang ` on a file's first line, completion lists the languages the
installed Racket can read, such as `racket/base`, `typed/racket`, and `info`. A
package installed while Racket runs shows after Restart Lisp.

Without `errortrace`, Racket reports where an error happened only as the module
and a line, such as `body of main.rkt`. The debugger shows the error message,
its type, such as `exn:fail:contract`, and that context. Frames have no locals.

## Troubleshooting

**`Racket was not found` or `Chez Scheme was not found`.** The message names
the command that installs it. If the program is in a folder that ZParen does
not search, set its path in Settings ▸ Lisp ▸ **Racket** or **Chez Scheme**.

**`cannot open module file` after a `require` at the REPL.** A relative path
is from the folder of the module the REPL is in, which the prompt names. At
`tests/main-test.rkt>`, write `(require "../main.rkt")`, not
`(require "main.rkt")`.

**`collection not found` for `rackunit` or another package.** The package is
not installed. Homebrew's `minimal-racket` has no `rackunit`. Add the package
to `deps` or `build-deps` in `info.rkt`, then click **Install** in the
**Packages** tab. Or run `raco pkg install --auto rackunit-lib`.

**A new language does not show after `#lang `.** ZParen reads the list of
languages once per session. After you install a package, choose Restart Lisp.

**`library (NAME) not found` in Chez Scheme.** Chez looks for libraries only
in the project folder, `src/`, `lib/` and `.akku/lib`. The file name must
match the library name, so `(shapes)` is in `shapes.sls`, and
`(shapes util)` is in `shapes/util.sls`.

**Packages come from another Racket version's catalog.** The Packages tab
warns when Racket's settings name the catalog of a release other than the one
that runs, such as 8.13 under Racket 9.3. That happens when Homebrew upgrades
Racket and keeps the old `/opt/homebrew/etc/racket/config.rktd`. Packages from
that catalog are compiled for the old version, so installs are slow and the
packages can fail to load. Run the command the warning shows. Then remove the
affected packages with `raco pkg remove --auto NAME` and install them again.

**Add finds no packages.** Add reads the Racket package catalog or the Akku
index from the web, so it needs a connection. Without one, edit `info.rkt` or
`Akku.manifest` yourself.

**The Docs panel shows no manual page.** The manuals are on the web, so the
panel needs a connection. A name your project defines has no page. A Racket
name shows a page only when the Racket docs list it. They include the docs of
most packages in the Racket package catalog.

**The Racket debugger shows only a line.** Without `errortrace`, Racket keeps
no frames. See [Racket](#racket).

**The Chez debugger shows no frames.** The procedure is inside a `library`
form, or Chez Scheme is older than version 10. See [Chez Scheme](#chez-scheme).
