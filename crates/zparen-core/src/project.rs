use crate::sexp::Sexp;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, TS, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[ts(export)]
pub enum DepManager {
    /// A project-local Quicklisp from `qlot install`.
    #[serde(rename_all = "camelCase")]
    Qlot { setup: String, installed: bool },
    /// ocicl's runtime fetches missing systems into `ocicl/` on load.
    #[serde(rename_all = "camelCase")]
    Ocicl { runtime: String },
    /// Dependency source trees checked into the project.
    #[serde(rename_all = "camelCase")]
    Vendor { dirs: Vec<String> },
    #[serde(rename_all = "camelCase")]
    Quicklisp { setup: String },
    /// Racket's package manager, for the packages a Racket project's info.rkt lists.
    Raco,
    /// Akku, for the packages a Chez project's Akku.manifest lists.
    Akku,
}

#[derive(Debug, Clone, Serialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Project {
    pub root: String,
    pub name: String,
    pub language: ProjectLanguage,
    pub managers: Vec<DepManager>,
}

/// The language a project's code is written in, which decides the Lisp it runs on.
#[derive(Debug, Clone, Copy, Serialize, TS, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
#[ts(export)]
pub enum ProjectLanguage {
    CommonLisp,
    Chez,
    Racket,
}

impl ProjectLanguage {
    /// Common Lisp when the root has a system definition, Lisp source, or a CL dependency file.
    /// Otherwise the language of the source files in the root or in `src/`, and
    /// Common Lisp when there are none, as for an empty folder.
    fn detect(root: &Path) -> ProjectLanguage {
        if root.join("qlfile").is_file() || root.join("ocicl.csv").is_file() {
            return ProjectLanguage::CommonLisp;
        }
        let names: Vec<String> = [root.to_path_buf(), root.join("src")]
            .iter()
            .filter_map(|d| std::fs::read_dir(d).ok())
            .flatten()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        let has = |exts: &[&str]| names.iter().any(|n| exts.iter().any(|x| n.ends_with(&format!(".{x}"))));
        if has(&["asd", "lisp", "lsp", "cl"]) || has_asd(root) {
            ProjectLanguage::CommonLisp
        } else if names.iter().any(|n| n == "info.rkt") || has(&["rkt"]) {
            ProjectLanguage::Racket
        } else if has(&["ss", "sls", "scm", "sld"]) {
            ProjectLanguage::Chez
        } else {
            ProjectLanguage::CommonLisp
        }
    }
}

/// How a new project gets its dependencies.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum NewDeps {
    /// The global Quicklisp, fetching on load.
    #[default]
    Quicklisp,
    /// ocicl, with versions pinned in the project's `ocicl.csv`.
    Ocicl,
}

/// The language a new project's code is written in.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum NewLanguage {
    #[default]
    Lisp,
    /// Coalton, a statically typed language inside Common Lisp.
    Coalton,
    /// Chez Scheme: a program and an R6RS library beside it, with no dependency manager.
    Chez,
    /// Racket: a module and the info.rkt that makes the folder a package.
    Racket,
}

const VENDOR_DIRS: [&str; 4] = ["vendor", "lib", "third_party", "deps"];

pub(crate) fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default()
}

pub fn quicklisp_setup() -> Option<PathBuf> {
    let h = home();
    [h.join("quicklisp/setup.lisp"), h.join(".quicklisp/setup.lisp"), h.join(".roswell/lisp/quicklisp/setup.lisp")]
        .into_iter()
        .find(|p| p.is_file())
}

/// `path` with the folders command line Lisp tools install to added after it:
/// Homebrew's, ~/.local/bin (ocicl), ~/.roswell/bin and ~/.qlot/bin (qlot).
/// Apps opened from the Finder get only /usr/bin:/bin:/usr/sbin:/sbin.
pub fn tool_path(path: &str, home: &Path) -> String {
    let mut dirs: Vec<String> = path.split(':').filter(|d| !d.is_empty()).map(String::from).collect();
    let extra = [
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/opt/homebrew/sbin"),
        PathBuf::from("/usr/local/bin"),
        home.join(".local/bin"),
        home.join(".roswell/bin"),
        home.join(".qlot/bin"),
    ];
    for d in extra {
        let d = d.display().to_string();
        if !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    dirs.join(":")
}

/// Gives this process, and every program it starts, the tool folders of [`tool_path`].
///
/// # Safety
/// Call it before any other thread starts, as changing the environment requires.
pub unsafe fn use_tool_path() {
    let path = std::env::var("PATH").unwrap_or_default();
    // SAFETY: the caller runs this before other threads exist.
    unsafe { std::env::set_var("PATH", tool_path(&path, &home())) };
}

/// Quicklisp's Coalton is the 2024-10-12 release, whose coalton-asdf has no .ct files.
pub const COALTON_NEEDS_OCICL: &str = "Coalton projects use ocicl, whose Coalton can read the project's .ct files.";

pub const OCICL_MISSING: &str = "ocicl is not set up. Install it with `brew install ocicl`, then run `ocicl setup`.";

pub fn ocicl_runtime() -> Option<PathBuf> {
    let p = home().join(".local/share/ocicl/ocicl-runtime.lisp");
    p.is_file().then_some(p)
}

fn name_of(root: &Path) -> String {
    root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn has_asd(dir: &Path) -> bool {
    walk_has_asd(dir, 3)
}

fn walk_has_asd(dir: &Path, depth: usize) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else { return false };
    entries.filter_map(Result::ok).any(|e| {
        let p = e.path();
        if p.is_dir() {
            depth > 0 && walk_has_asd(&p, depth - 1)
        } else {
            p.extension().is_some_and(|x| x == "asd")
        }
    })
}

impl Project {
    pub fn detect(root: &Path) -> Project {
        let language = ProjectLanguage::detect(root);
        let mut managers = Vec::new();
        if language != ProjectLanguage::CommonLisp {
            if language == ProjectLanguage::Racket && root.join("info.rkt").is_file() {
                managers.push(DepManager::Raco);
            }
            if language == ProjectLanguage::Chez && root.join("Akku.manifest").is_file() {
                managers.push(DepManager::Akku);
            }
            return Project { root: root.display().to_string(), name: name_of(root), language, managers };
        }
        if root.join("qlfile").is_file() {
            let setup = root.join(".qlot/setup.lisp");
            managers.push(DepManager::Qlot { installed: setup.is_file(), setup: setup.display().to_string() });
        }
        if root.join("ocicl.csv").is_file() || root.join("ocicl").is_dir() {
            if let Some(runtime) = ocicl_runtime() {
                managers.push(DepManager::Ocicl { runtime: runtime.display().to_string() });
            }
        }
        let vendor: Vec<String> = VENDOR_DIRS
            .iter()
            .map(|d| root.join(d))
            .filter(|d| d.is_dir() && has_asd(d))
            .map(|d| d.display().to_string())
            .collect();
        if !vendor.is_empty() {
            managers.push(DepManager::Vendor { dirs: vendor });
        }
        // qlot ships its own Quicklisp, and ocicl fetches what loads ask for, so the
        // global Quicklisp would shadow either and fetch from its own dists instead.
        let own = managers.iter().any(|m| matches!(m, DepManager::Qlot { .. } | DepManager::Ocicl { .. }));
        if !own {
            if let Some(setup) = quicklisp_setup() {
                managers.push(DepManager::Quicklisp { setup: setup.display().to_string() });
            }
        }
        Project { root: root.display().to_string(), name: name_of(root), language, managers }
    }

    /// Plain ASDF forms that prepare an image for this project, in load order.
    pub fn setup_forms(&self) -> Vec<Sexp> {
        let load = |path: &str| Sexp::list([Sexp::sym("cl:load"), Sexp::str(path)]);
        let dir = |path: &str| Sexp::list([Sexp::sym("uiop:ensure-directory-pathname"), Sexp::str(path)]);
        let tree = |path: &str| Sexp::list([Sexp::sym("cl:list"), Sexp::kw("tree"), dir(path)]);
        let mut forms = vec![Sexp::list([Sexp::sym("cl:require"), Sexp::kw("asdf")])];
        let mut trees = vec![tree(&self.root)];
        for m in &self.managers {
            match m {
                DepManager::Qlot { setup, installed: true } | DepManager::Quicklisp { setup } => forms.push(load(setup)),
                DepManager::Qlot { installed: false, .. } => {}
                // A startup image has the runtime already, and loading it again redefines its constants.
                DepManager::Ocicl { runtime } => forms.push(Sexp::list([
                    Sexp::sym("cl:unless"),
                    Sexp::list([Sexp::sym("cl:find-package"), Sexp::str("OCICL-RUNTIME")]),
                    load(runtime),
                ])),
                DepManager::Vendor { dirs } => trees.extend(dirs.iter().map(|d| tree(d))),
                // Scheme projects run no SBCL setup.
                DepManager::Raco | DepManager::Akku => {}
            }
        }
        forms.push(Sexp::list([Sexp::sym("uiop:chdir"), dir(&self.root)]));
        forms.push(Sexp::list([Sexp::sym("cl:setf"), Sexp::sym("cl:*default-pathname-defaults*"), dir(&self.root)]));
        let mut registry = vec![Sexp::sym("cl:list"), Sexp::kw("source-registry")];
        registry.extend(trees);
        registry.push(Sexp::kw("inherit-configuration"));
        forms.push(Sexp::list([Sexp::sym("asdf:initialize-source-registry"), Sexp::List(registry)]));
        forms
    }

    /// `sbcl` arguments that build SYSTEM's executable with `asdf:make`.
    pub fn build_args(&self, system: &str) -> Vec<String> {
        let mut args = vec!["--noinform".to_string(), "--non-interactive".into(), "--no-userinit".into()];
        for f in self.setup_forms() {
            args.push("--eval".into());
            args.push(f.to_string());
        }
        args.push("--eval".into());
        args.push(Sexp::list([Sexp::sym("asdf:make"), Sexp::str(system)]).to_string());
        args
    }

    /// The shell command that installs declared dependencies, when the
    /// project's manager has one.
    pub fn install_command(&self) -> Option<Vec<String>> {
        self.managers.iter().find_map(|m| match m {
            DepManager::Qlot { .. } => Some(vec!["qlot".into(), "install".into()]),
            DepManager::Ocicl { .. } if Path::new(&self.root).join("ocicl.csv").is_file() => {
                Some(vec!["ocicl".into(), "install".into()])
            }
            _ => None,
        })
    }

    /// The shell command that updates dependencies to their latest releases,
    /// for managers run as programs. Quicklisp updates from inside the image.
    pub fn update_command(&self) -> Option<Vec<String>> {
        self.managers.iter().find_map(|m| match m {
            DepManager::Qlot { .. } => Some(vec!["qlot".into(), "update".into()]),
            DepManager::Ocicl { .. } => Some(vec!["ocicl".into(), "latest".into()]),
            _ => None,
        })
    }

    /// The shell command that updates one dependency to its latest release, for
    /// managers that pin each one. Quicklisp updates whole dists only.
    pub fn update_one_command(&self, system: &str) -> Option<Vec<String>> {
        self.managers.iter().find_map(|m| match m {
            DepManager::Qlot { .. } => Some(vec!["qlot".into(), "update".into(), system.into()]),
            DepManager::Ocicl { .. } => Some(vec!["ocicl".into(), "latest".into(), system.into()]),
            _ => None,
        })
    }

    /// The shell command that pins a dependency to VERSION, for ocicl.
    pub fn pin_command(&self, system: &str, version: &str) -> Option<Vec<String>> {
        self.managers.iter().find_map(|m| match m {
            DepManager::Ocicl { .. } => Some(vec!["ocicl".into(), "install".into(), format!("{system}:{version}")]),
            _ => None,
        })
    }

    /// The shell command that drops a dependency's pin and download, for ocicl.
    pub fn unpin_command(&self, system: &str) -> Option<Vec<String>> {
        self.managers.iter().find_map(|m| match m {
            DepManager::Ocicl { .. } => Some(vec!["ocicl".into(), "remove".into(), system.into()]),
            _ => None,
        })
    }

    /// The shell command that fetches a newly declared dependency.
    pub fn fetch_command(&self, system: &str) -> Option<Vec<String>> {
        self.managers.iter().find_map(|m| match m {
            DepManager::Qlot { .. } => Some(vec!["qlot".into(), "install".into()]),
            DepManager::Ocicl { .. } => Some(vec!["ocicl".into(), "install".into(), system.into()]),
            _ => None,
        })
    }
}

/// The file a new project's code starts in, relative to its root.
fn main_file(language: NewLanguage) -> &'static str {
    match language {
        NewLanguage::Lisp => "src/main.lisp",
        NewLanguage::Coalton => "src/main.ct",
        NewLanguage::Chez => "main.ss",
        NewLanguage::Racket => "main.rkt",
    }
}

/// Whether NAME suits a new project's folder and ASDF system.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Creates a new ASDF project with a package, a main file and a test system,
/// and for ocicl an empty `ocicl.csv` that `ocicl install` fills.
pub fn create(parent: &Path, name: &str, deps: NewDeps, language: NewLanguage) -> std::io::Result<PathBuf> {
    if !valid_name(name) {
        return Err(std::io::Error::other("project names use lowercase letters, digits and dashes"));
    }
    match language {
        NewLanguage::Chez => return create_chez(parent, name),
        NewLanguage::Racket => return create_racket(parent, name),
        NewLanguage::Lisp | NewLanguage::Coalton => {}
    }
    if language == NewLanguage::Coalton && deps != NewDeps::Ocicl {
        return Err(std::io::Error::other(COALTON_NEEDS_OCICL));
    }
    if deps == NewDeps::Ocicl && ocicl_runtime().is_none() {
        return Err(std::io::Error::other(OCICL_MISSING));
    }
    let root = parent.join(name);
    if root.exists() {
        return Err(std::io::Error::other(format!("{} already exists", root.display())));
    }
    // Coalton's own file type, .ct, is Lisp syntax that coalton-asdf compiles with Coalton's reader.
    let (asdf_extensions, depends, uses, main_kind) = match language {
        NewLanguage::Lisp => ("", "", "#:cl", ":file"),
        NewLanguage::Chez | NewLanguage::Racket => unreachable!("Scheme projects are made above"),
        // coalton-asdf ships inside the coalton release, so a manager that fetches by
        // release, as ocicl does, finds it only once coalton is there.
        NewLanguage::Coalton => ("  :defsystem-depends-on (\"coalton\" \"coalton-asdf\")\n", "\"coalton\"", "#:coalton #:coalton-prelude", ":ct-file"),
    };
    std::fs::create_dir_all(root.join("src"))?;
    std::fs::create_dir_all(root.join("tests"))?;
    let files = [
        (
            format!("{name}.asd"),
            format!(
                r#"(defsystem "{name}"
  :description "{name}"
  :version "0.1.0"
{asdf_extensions}  :depends-on ({depends})
  :components ((:module "src"
                :components ((:file "package")
                             ({main_kind} "main" :depends-on ("package")))))
  :in-order-to ((test-op (test-op "{name}/tests")))
  :build-operation "program-op"
  :build-pathname "bin/{name}"
  :entry-point "{name}:main")

(defsystem "{name}/tests"
  :depends-on ("{name}")
  :components ((:module "tests" :components ((:file "main"))))
  :perform (test-op (op c) (symbol-call :{name}/tests :run)))
"#
            ),
        ),
        (
            "src/package.lisp".into(),
            format!("(defpackage #:{name}\n  (:use {uses})\n  (:export #:main #:greet))\n"),
        ),
        (
            main_file(language).into(),
            match language {
                NewLanguage::Lisp => format!(
                    r#"(in-package #:{name})

(defun greet (name)
  (format nil "Hello, ~a!" name))

(defun main ()
  (write-line (greet "world")))
"#
                ),
                NewLanguage::Chez | NewLanguage::Racket => unreachable!("Scheme projects are made above"),
                NewLanguage::Coalton => format!(
                    r#"(in-package #:{name})

(coalton-toplevel
  (declare greet (String -> String))
  (define (greet name)
    (<> "Hello, " (<> name "!"))))

(cl:defun main ()
  (cl:write-line (greet "world")))
"#
                ),
            },
        ),
        (
            "tests/main.lisp".into(),
            format!(
                r#"(defpackage #:{name}/tests
  (:use #:cl)
  (:export #:run))

(in-package #:{name}/tests)

(defun run ()
  (assert (string= ({name}:greet "Lisp") "Hello, Lisp!"))
  (format t "~&All tests passed.~%")
  t)
"#
            ),
        ),
        (".gitignore".into(), "*.fasl\nbin/\n.qlot/\nocicl/\n".into()),
    ];
    // ocicl.csv records each system's exact version; ocicl/ is what `ocicl install` downloads.
    let files: Vec<(String, String)> = match deps {
        NewDeps::Ocicl => files.into_iter().chain([("ocicl.csv".to_string(), String::new())]).collect(),
        NewDeps::Quicklisp => files.into_iter().collect(),
    };
    for (path, body) in files {
        std::fs::write(root.join(path), body)?;
    }
    Ok(root)
}

/// Writes FILES under a new folder PARENT/NAME, and leaves an existing folder alone.
fn write_project(parent: &Path, name: &str, files: &[(String, String)]) -> std::io::Result<PathBuf> {
    let root = parent.join(name);
    if root.exists() {
        return Err(std::io::Error::other(format!("{} already exists", root.display())));
    }
    for (path, body) in files {
        let path = root.join(path);
        std::fs::create_dir_all(path.parent().unwrap_or(&root))?;
        std::fs::write(path, body)?;
    }
    Ok(root)
}

/// Creates a Chez Scheme project: the program `main.ss`, the library `(NAME)` in
/// `src/`, a test script, and a Makefile that runs both with `src/` on the library path.
fn create_chez(parent: &Path, name: &str) -> std::io::Result<PathBuf> {
    write_project(
        parent,
        name,
        &[
            (
                format!("src/{name}.sls"),
                format!(
                    r#"(library ({name})
  (export greet)
  (import (rnrs))

  (define (greet name)
    (string-append "Hello, " name "!")))
"#
                ),
            ),
            (
                main_file(NewLanguage::Chez).into(),
                format!(
                    r#"(import (rnrs) ({name}))

(display (greet "world"))
(newline)
"#
                ),
            ),
            (
                "tests/run.ss".into(),
                format!(
                    r#"(import (rnrs) ({name}))

(define failures 0)

(define (check name actual expected)
  (unless (equal? actual expected)
    (set! failures (+ failures 1))
    (display "FAIL ")
    (display name)
    (display ": expected ")
    (write expected)
    (display ", got ")
    (write actual)
    (newline)))

(check "greet" (greet "Chez") "Hello, Chez!")

(if (zero? failures)
    (begin (display "All tests passed.") (newline))
    (error 'tests "tests failed" failures))
"#
                ),
            ),
            (
                "Makefile".into(),
                "CHEZ ?= $(shell command -v chez || command -v chezscheme || command -v scheme)\n\n\
                 run:\n\t$(CHEZ) --libdirs src --script main.ss\n\n\
                 test:\n\t$(CHEZ) --libdirs src --script tests/run.ss\n\n\
                 .PHONY: run test\n"
                    .into(),
            ),
            // Chez writes compiled libraries as .so files, and whole programs as .wpo files.
            (".gitignore".into(), "*.so\n*.wpo\n".into()),
            (
                "README.md".into(),
                format!(
                    r#"# {name}

A Chez Scheme program and its library.

- `main.ss` is the program.
- `src/{name}.sls` is the library `({name})`.
- `tests/run.ss` tests the library.

## Run

    make run

This runs `chez --libdirs src --script main.ss`. Some systems name the program
`scheme` or `chezscheme`. Set `CHEZ` to choose it, as in `make run CHEZ=scheme`.

## Test

    make test
"#
                ),
            ),
        ],
    )
}

/// Creates a Racket package: `main.rkt`, a module with a main submodule, a rackunit
/// test in `tests/`, and the `info.rkt` that lets `raco pkg install` install the folder.
fn create_racket(parent: &Path, name: &str) -> std::io::Result<PathBuf> {
    write_project(
        parent,
        name,
        &[
            (
                "info.rkt".into(),
                format!(
                    r#"#lang info
(define collection "{name}")
(define deps '("base"))
(define build-deps '("rackunit-lib"))
(define pkg-desc "{name}")
(define version "0.1.0")
"#
                ),
            ),
            (
                main_file(NewLanguage::Racket).into(),
                format!(
                    r#"#lang racket/base

(provide greet)

(define (greet name)
  (string-append "Hello, " name "!"))

(module+ main
  (require racket/cmdline)
  (define who (make-parameter "world"))
  (command-line
   #:program "{name}"
   #:once-each
   [("-n" "--name") name "Who to greet" (who name)]
   #:args ()
   (displayln (greet (who)))))
"#
                ),
            ),
            // The tests are in their own module, so main.rkt loads without rackunit installed.
            (
                "tests/main-test.rkt".into(),
                r#"#lang racket/base

(module+ test
  (require rackunit "../main.rkt")

  (test-case "greet"
    (check-equal? (greet "Racket") "Hello, Racket!")))
"#
                .into(),
            ),
            // Racket compiles modules into compiled/ folders beside them, and raco setup writes doc/.
            (".gitignore".into(), "compiled/\n/doc/\n.DS_Store\n*~\n".into()),
            (
                "README.md".into(),
                format!(
                    r#"# {name}

A Racket package.

- `main.rkt` is the package's module. Its `main` submodule is the program.
- `tests/main-test.rkt` tests it with rackunit.
- `info.rkt` names the packages it needs.

## Run

    racket main.rkt
    racket main.rkt --name Racket

## Test

    raco pkg install --auto rackunit-lib
    raco test tests

The first command is needed once, when rackunit is not installed.

## Install

    raco pkg install --auto

This installs the folder as the `{name}` collection, so other code can
`(require {name})`.
"#
                ),
            ),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("zparen-project-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_project_is_in_the_language_its_files_are_in() {
        let at = |name: &str, files: &[&str]| {
            let root = tmp(name);
            for f in files {
                let path = root.join(f);
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, "").unwrap();
            }
            Project::detect(&root)
        };
        assert_eq!(at("lang-empty", &[]).language, ProjectLanguage::CommonLisp, "an empty folder stays Common Lisp");
        assert_eq!(at("lang-cl", &["app.asd", "src/main.lisp"]).language, ProjectLanguage::CommonLisp);
        assert_eq!(at("lang-cl-scm", &["app.asd", "tools/x.scm", "notes.rkt"]).language, ProjectLanguage::CommonLisp, "a system definition wins");
        assert_eq!(at("lang-qlot", &["qlfile", "main.rkt"]).language, ProjectLanguage::CommonLisp);
        assert_eq!(at("lang-cl-deep", &["systems/app/app.asd", "bench.ss", "notes.rkt"]).language, ProjectLanguage::CommonLisp, "a system in a subfolder wins");
        assert_eq!(at("lang-cl-script", &["main.lisp", "build.scm"]).language, ProjectLanguage::CommonLisp, "Lisp source without a system stays Common Lisp");
        assert_eq!(at("lang-racket", &["info.rkt"]).language, ProjectLanguage::Racket);
        assert_eq!(at("lang-racket-src", &["src/main.rkt"]).language, ProjectLanguage::Racket);
        assert_eq!(at("lang-chez", &["main.ss", "lib/util.sls"]).language, ProjectLanguage::Chez);
        assert_eq!(at("lang-chez-src", &["src/points.sls"]).language, ProjectLanguage::Chez);
        let chez = at("lang-chez-managers", &["main.ss"]);
        assert!(chez.managers.is_empty(), "a Chez project has no Common Lisp dependency managers: {:?}", chez.managers);
        assert_eq!(at("lang-chez-akku", &["main.ss", "Akku.manifest"]).managers, vec![DepManager::Akku]);
        assert_eq!(at("lang-racket-pkg", &["main.rkt", "info.rkt"]).managers, vec![DepManager::Raco]);
        assert!(at("lang-racket-bare", &["main.rkt"]).managers.is_empty(), "a Racket folder with no info.rkt is no package");
        assert!(!at("lang-cl-info", &["app.asd", "info.rkt", "Akku.manifest"]).managers.iter().any(|m| matches!(m, DepManager::Raco | DepManager::Akku)));
    }

    #[test]
    fn detects_vendor_and_qlot() {
        let root = tmp("detect");
        std::fs::create_dir_all(root.join("vendor/dep")).unwrap();
        std::fs::write(root.join("vendor/dep/dep.asd"), "(defsystem \"dep\")").unwrap();
        std::fs::write(root.join("qlfile"), "ql alexandria :latest").unwrap();
        let p = Project::detect(&root);
        assert!(matches!(&p.managers[0], DepManager::Qlot { installed: false, .. }));
        assert!(matches!(&p.managers[1], DepManager::Vendor { dirs } if dirs.len() == 1));
        assert!(!p.managers.iter().any(|m| matches!(m, DepManager::Quicklisp { .. })), "qlot replaces global quicklisp");
        assert_eq!(p.install_command(), Some(vec!["qlot".to_string(), "install".to_string()]));
    }

    #[test]
    fn setup_ends_with_project_registration() {
        let root = tmp("setup");
        let forms = Project::detect(&root).setup_forms();
        assert!(forms.last().unwrap().to_string().starts_with("(asdf:initialize-source-registry"));
    }

    #[test]
    fn setup_runs_again_in_an_image_that_has_the_ocicl_runtime() {
        let root = tmp("ocicl-again");
        // ocicl's runtime defines its version as a string constant, which loading it twice redefines.
        let runtime = root.join("ocicl-runtime.lisp");
        std::fs::write(&runtime, "(defpackage #:ocicl-runtime (:use #:cl))\n(in-package #:ocicl-runtime)\n(defconstant +version+ \"2.20.0\")\n").unwrap();
        let p = Project { root: root.display().to_string(), name: "ocicl-again".into(), language: ProjectLanguage::CommonLisp, managers: vec![DepManager::Ocicl { runtime: runtime.display().to_string() }] };
        let mut cmd = std::process::Command::new("sbcl");
        cmd.args(["--noinform", "--non-interactive", "--no-userinit"]);
        // A saved image has run the setup once already; starting from it runs it again.
        for f in p.setup_forms().iter().chain(p.setup_forms().iter()) {
            cmd.arg("--eval").arg(f.to_string());
        }
        let out = cmd.output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn tool_folders_follow_the_path_once() {
        let home = Path::new("/Users/me");
        let path = tool_path("/usr/bin:/bin:/opt/homebrew/bin", home);
        assert!(path.starts_with("/usr/bin:/bin:/opt/homebrew/bin:"), "the path as it was comes first: {path}");
        assert_eq!(path.matches("/opt/homebrew/bin").count(), 1, "{path}");
        assert!(path.contains("/Users/me/.local/bin") && path.contains("/Users/me/.roswell/bin"), "{path}");
    }

    #[test]
    fn creates_projects_and_rejects_bad_names() {
        let parent = tmp("create");
        let root = create(&parent, "hello-zen", NewDeps::Quicklisp, NewLanguage::Lisp).unwrap();
        assert!(root.join("hello-zen.asd").is_file());
        assert!(!root.join("ocicl.csv").exists());
        assert!(create(&parent, "hello-zen", NewDeps::Quicklisp, NewLanguage::Lisp).is_err());
        assert!(create(&parent, "Bad Name", NewDeps::Quicklisp, NewLanguage::Lisp).is_err());
    }

    #[test]
    fn a_coalton_project_depends_on_coalton_and_defines_its_code_in_coalton() {
        let parent = tmp("create-coalton");
        let quicklisp = create(&parent, "ql-zen", NewDeps::Quicklisp, NewLanguage::Coalton).unwrap_err();
        assert_eq!(quicklisp.to_string(), COALTON_NEEDS_OCICL);
        assert!(!parent.join("ql-zen").exists(), "nothing is created");
        let plain = create(&parent, "lisp-zen", NewDeps::Quicklisp, NewLanguage::Lisp).unwrap();
        let plain_asd = std::fs::read_to_string(plain.join("lisp-zen.asd")).unwrap();
        assert!(plain_asd.contains("  :version \"0.1.0\"\n  :depends-on ()") && !plain_asd.contains("defsystem-depends-on"), "{plain_asd}");
        assert!(plain_asd.contains("(:file \"main\" :depends-on (\"package\"))") && plain.join("src/main.lisp").is_file());
        let Ok(root) = create(&parent, "co-zen", NewDeps::Ocicl, NewLanguage::Coalton) else {
            assert!(ocicl_runtime().is_none(), "only a Mac without ocicl set up cannot make one");
            return;
        };
        let read = |p: &str| std::fs::read_to_string(root.join(p)).unwrap();
        assert!(read("co-zen.asd").contains("  :version \"0.1.0\"\n  :defsystem-depends-on (\"coalton\" \"coalton-asdf\")\n  :depends-on (\"coalton\")"));
        assert!(read("co-zen.asd").contains("(:ct-file \"main\" :depends-on (\"package\"))"), "Coalton code is in Coalton's file type");
        assert!(root.join("ocicl.csv").is_file());
        assert!(!root.join("src/main.lisp").exists());
        assert!(read("src/main.ct").contains("(coalton-toplevel\n  (declare greet (String -> String))"));
        assert!(read("src/package.lisp").contains("(:use #:coalton #:coalton-prelude)"));
        assert!(read("tests/main.lisp").contains("(co-zen:greet \"Lisp\")"), "tests call the Coalton function from Lisp");
    }

    #[test]
    fn a_chez_project_is_a_program_a_library_and_tests_that_chez_runs() {
        let parent = tmp("create-chez");
        // Chez has no dependency manager, so the choice of one is not checked.
        let root = create(&parent, "chez-zen", NewDeps::Ocicl, NewLanguage::Chez).unwrap();
        assert_eq!(Project::detect(&root).language, ProjectLanguage::Chez);
        for file in ["main.ss", "src/chez-zen.sls", "tests/run.ss", "Makefile", ".gitignore", "README.md"] {
            assert!(root.join(file).is_file(), "{file}");
        }
        assert!(!root.join("chez-zen.asd").exists());
        assert!(create(&parent, "chez-zen", NewDeps::Quicklisp, NewLanguage::Chez).is_err(), "an existing folder is left alone");
        let chez = crate::session::find_chez();
        if !chez.is_file() {
            eprintln!("skipped running main.ss: Chez Scheme is not installed");
            return;
        }
        let run = |script: &str| std::process::Command::new(&chez).args(["--libdirs", "src", "--script", script]).current_dir(&root).output().unwrap();
        let out = run("main.ss");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(String::from_utf8_lossy(&out.stdout), "Hello, world!\n");
        let out = run("tests/run.ss");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(String::from_utf8_lossy(&out.stdout), "All tests passed.\n");
        let out = std::process::Command::new("make").args(["test", &format!("CHEZ={}", chez.display())]).current_dir(&root).output().unwrap();
        assert!(out.status.success(), "the Makefile runs the tests: {}", String::from_utf8_lossy(&out.stderr));
        std::fs::write(root.join("src/chez-zen.sls"), std::fs::read_to_string(root.join("src/chez-zen.sls")).unwrap().replace("!\"", "\"")).unwrap();
        let out = run("tests/run.ss");
        assert!(!out.status.success(), "a failed check fails the run");
        assert!(String::from_utf8_lossy(&out.stdout).contains("FAIL greet: expected \"Hello, Chez!\", got \"Hello, Chez\""));
    }

    #[test]
    fn a_racket_project_is_a_package_whose_main_module_and_tests_racket_runs() {
        let parent = tmp("create-racket");
        let root = create(&parent, "racket-zen", NewDeps::Ocicl, NewLanguage::Racket).unwrap();
        let project = Project::detect(&root);
        assert_eq!(project.language, ProjectLanguage::Racket);
        assert!(project.managers.iter().any(|m| matches!(m, DepManager::Raco { .. })), "{:?}", project.managers);
        for file in ["main.rkt", "info.rkt", "tests/main-test.rkt", ".gitignore", "README.md"] {
            assert!(root.join(file).is_file(), "{file}");
        }
        assert!(std::fs::read_to_string(root.join(".gitignore")).unwrap().starts_with("compiled/\n"));
        assert!(!root.join("racket-zen.asd").exists());
        assert!(create(&parent, "racket-zen", NewDeps::Quicklisp, NewLanguage::Racket).is_err(), "an existing folder is left alone");
        let racket = crate::session::find_racket();
        if !racket.is_file() {
            eprintln!("skipped running main.rkt: Racket is not installed");
            return;
        }
        let run = |args: &[&str]| std::process::Command::new(&racket).args(args).current_dir(&root).output().unwrap();
        let out = run(&["main.rkt"]);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(String::from_utf8_lossy(&out.stdout), "Hello, world!\n");
        let out = run(&["main.rkt", "--name", "Racket"]);
        assert_eq!(String::from_utf8_lossy(&out.stdout), "Hello, Racket!\n");
        let rackunit = run(&["-e", "(require rackunit)"]).status.success();
        if !rackunit {
            eprintln!("skipped running the tests: rackunit is not installed");
            return;
        }
        let out = run(&["-l", "racket/base", "-e", "(dynamic-require '(submod \"tests/main-test.rkt\" test) #f)"]);
        assert!(out.status.success() && out.stderr.is_empty(), "{}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn an_ocicl_project_pins_its_dependencies_and_leaves_quicklisp_out() {
        let parent = tmp("create-ocicl");
        match create(&parent, "oc-zen", NewDeps::Ocicl, NewLanguage::Lisp) {
            Ok(root) => {
                assert!(root.join("ocicl.csv").is_file());
                let managers = Project::detect(&root).managers;
                assert!(managers.iter().any(|m| matches!(m, DepManager::Ocicl { .. })), "{managers:?}");
                assert!(!managers.iter().any(|m| matches!(m, DepManager::Quicklisp { .. })), "{managers:?}");
            }
            // Without ocicl set up nothing is created, and the message says how to set it up.
            Err(e) => {
                assert!(ocicl_runtime().is_none());
                assert_eq!(e.to_string(), OCICL_MISSING);
                assert!(!parent.join("oc-zen").exists());
            }
        }
    }
}
