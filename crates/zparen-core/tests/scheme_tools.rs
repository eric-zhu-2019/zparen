//! The MCP tools and the manual lookup in Racket and Chez Scheme projects.
//! Each test skips when its program is not installed; the manual lookup also
//! skips when its site cannot be reached.

use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use zparen_core::session::{SessionConfig, find_chez, find_racket};
use zparen_core::tools;
use zparen_core::workbench::{Request, Response, Workbench};

fn resources() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../resources")
}

async fn open(name: &str, files: &[(&str, &str)]) -> (Arc<Workbench>, PathBuf) {
    let root = std::env::temp_dir().join(format!("zparen-tools-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    for (f, text) in files {
        let p = root.join(f);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }
    let wb = Workbench::new(SessionConfig::new(resources()));
    wb.handle(Request::OpenProject { root: root.display().to_string() }).await.unwrap();
    wb.handle(Request::StartSession).await.unwrap();
    (wb, root)
}

async fn call(wb: &Arc<Workbench>, name: &str, args: serde_json::Value) -> Result<String, String> {
    let r = tools::call(wb, name, args).await;
    eprintln!("--- {name}\n{r:?}");
    r
}

async fn manual(wb: &Arc<Workbench>, symbol: &str, package: &str) -> Option<Vec<String>> {
    let Response::ManualPages { pages } = wb.handle(Request::ManualPages { symbol: symbol.into(), package: package.into() }).await.unwrap() else { panic!() };
    pages.map(|p| p.into_iter().map(|p| p.url).collect())
}

const MAIN_RKT: &str = "#lang racket/base\n(provide greet)\n(define (greet who) (string-append \"Hello, \" who \"!\"))\n";
const INFO_RKT: &str = "#lang info\n(define collection \"p\")\n(define deps '(\"base\"))\n";
const TEST_RKT: &str = "#lang racket/base\n(module+ test\n  (require rackunit \"../main.rkt\")\n  (test-case \"greets\" (check-equal? (greet \"a\") \"Hello, a!\"))\n  (test-case \"breaks\" (check-equal? (greet \"a\") \"Hi\")))\n";

#[tokio::test]
async fn the_tools_work_in_a_racket_project_or_say_why_not() {
    if !find_racket().is_file() {
        return eprintln!("skipped: Racket is not installed");
    }
    let (wb, root) = open("racket", &[("main.rkt", MAIN_RKT), ("info.rkt", INFO_RKT), ("tests/main-test.rkt", TEST_RKT)]).await;
    let main = root.join("main.rkt").display().to_string();

    let info = call(&wb, "project_info", json!({})).await.unwrap();
    assert!(info.contains("Language: Racket") && info.contains("running, Racket v"), "{info}");
    assert!(!info.contains("SBCL") && !info.contains("ASDF"), "{info}");
    assert!(info.contains("Packages:\n  base\n"), "{info}");

    assert_eq!(call(&wb, "eval", json!({"form": "(greet \"MCP\")", "package": main})).await.unwrap(), "Values:\n\"Hello, MCP!\"");
    let found = call(&wb, "find_definitions", json!({"name": "greet", "package": main})).await.unwrap();
    assert!(found.contains("main.rkt:3"), "evaluating in the module loaded it: {found}");
    let names = call(&wb, "apropos", json!({"query": "string-app"})).await.unwrap();
    assert!(names.starts_with("string-append (function)"), "{names}");

    for tool in ["list_packages", "who_calls", "load_system"] {
        let why = call(&wb, tool, json!({"name": "greet"})).await.unwrap_err();
        assert!(!why.contains("unsupported"), "{tool} says why it does not apply: {why}");
    }

    let has_rackunit = std::process::Command::new(find_racket()).args(["-l", "racket/base", "-l", "rackunit", "-e", "1"]).output().unwrap().status.success();
    if has_rackunit {
        let run = call(&wb, "run_tests", json!({"name": "p"})).await.unwrap_err();
        assert!(run.starts_with("FAIL\n1 passed, 1 failed, 0 skipped."), "{run}");
        assert!(run.contains("FAILED tests/main-test.rkt / breaks"), "{run}");
    }

    match manual(&wb, "map", &main).await {
        Some(pages) => assert!(pages[0].starts_with("https://docs.racket-lang.org/reference/pairs.html#"), "{pages:?}"),
        None => eprintln!("skipped the manual: docs.racket-lang.org cannot be reached"),
    }
    assert_eq!(manual(&wb, "greet", &main).await, Some(vec![]), "the project's own function has no manual page");

    let Response::DependencyTree { roots: Some(roots) } = wb.handle(Request::DependencyTree).await.unwrap() else { panic!() };
    let base = &roots[0];
    assert_eq!((base.name.as_str(), base.installed), ("base", true), "{roots:?}");
    match wb.handle(Request::FindPackages { query: "rackunit".into() }).await.unwrap() {
        Response::CatalogPackages { items: Some(items) } => assert!(items.iter().any(|p| p.name == "rackunit-lib"), "{items:?}"),
        Response::CatalogPackages { items: None } => eprintln!("skipped the catalog: pkgs.racket-lang.org cannot be reached"),
        other => panic!("{other:?}"),
    }
    wb.stop().await;
}

#[tokio::test]
async fn a_racket_tree_shows_what_each_installed_package_needs() {
    if !find_racket().is_file() {
        return eprintln!("skipped: Racket is not installed");
    }
    let has_rackunit = std::process::Command::new(find_racket()).args(["-l", "racket/base", "-l", "rackunit", "-e", "1"]).output().unwrap().status.success();
    if !has_rackunit {
        return eprintln!("skipped: rackunit is not installed");
    }
    let info = "#lang info\n(define deps '(\"base\" \"zparen-no-such-package\" (\"racket\" #:version \"8.0\")))\n(define build-deps '(\"rackunit-lib\"))\n";
    let (wb, _) = open("racket-tree", &[("main.rkt", MAIN_RKT), ("info.rkt", info)]).await;
    let Response::DependencyTree { roots: Some(roots) } = wb.handle(Request::DependencyTree).await.unwrap() else { panic!() };
    let names: Vec<(&str, bool)> = roots.iter().map(|r| (r.name.as_str(), r.installed)).collect();
    assert_eq!(names, [("base", true), ("zparen-no-such-package", false), ("racket", true), ("rackunit-lib", true)]);

    let Response::Dependencies { deps } = wb.handle(Request::Dependencies { names: vec![] }).await.unwrap() else { panic!() };
    let racket = String::from_utf8(std::process::Command::new(find_racket()).args(["-e", "(display (version))"]).output().unwrap().stdout).unwrap();
    let dep = |n: &str| deps.iter().find(|d| d.name == n).unwrap();
    assert_eq!(dep("base").installed_version, racket, "base's version is Racket's");
    assert_eq!(dep("racket").installed_version, racket, "\"racket\" is the Racket running");
    assert_eq!((dep("racket").version.as_str(), dep("zparen-no-such-package").installed_version.as_str()), ("8.0", ""));
    assert!(!dep("rackunit-lib").installed_version.is_empty(), "{:?}", dep("rackunit-lib"));
    for d in &deps {
        eprintln!("{} {:?} {:?}", d.name, d.installed_version, d.problem);
    }
    assert_eq!(dep("base").problem, "", "base is compiled for the Racket running");
    let Response::PackageCatalogs { catalogs } = wb.handle(Request::PackageCatalogs).await.unwrap() else { panic!() };
    assert!(catalogs.iter().any(|c| c.starts_with("https://")), "{catalogs:?}");
    let rackunit = &roots[3];
    let children: Vec<(&str, bool)> = rackunit.children.iter().map(|c| (c.name.as_str(), c.repeated)).collect();
    assert!(children.contains(&("base", true)), "base shows in full at the top, so it repeats under rackunit-lib: {children:?}");
    assert!(children.iter().any(|(n, _)| *n == "testing-util-lib"), "{children:?}");
    assert!(roots[0].children.iter().all(|c| c.name != "racket"), "base's \"racket\" names the Racket version, not a package: {:?}", roots[0].children);
    wb.stop().await;
}

#[tokio::test]
async fn the_tools_work_in_a_chez_project_or_say_why_not() {
    if !find_chez().is_file() {
        return eprintln!("skipped: Chez Scheme is not installed");
    }
    let lib = "(library (shapes) (export area) (import (chezscheme)) (define (area r) (* r r)))\n";
    let tests = "(import (chezscheme) (shapes))\n(unless (= (area 2) 4) (error 'tests \"area\"))\n(display \"All tests passed.\")\n";
    let (wb, _) = open("chez", &[("main.ss", "(import (chezscheme) (shapes))\n(display (area 3))\n"), ("src/shapes.sls", lib), ("tests/run.ss", tests)]).await;

    let info = call(&wb, "project_info", json!({})).await.unwrap();
    assert!(info.contains("Language: Chez Scheme") && info.contains("running, Chez Scheme Version"), "{info}");
    assert!(info.contains("Dependency managers:\n  none\n") && !info.contains("SBCL"), "{info}");

    let names = call(&wb, "apropos", json!({"query": "string-app"})).await.unwrap();
    assert!(names.starts_with("string-append (function)"), "{names}");
    for tool in ["list_packages", "who_calls", "load_system", "run_tests"] {
        let why = call(&wb, tool, json!({"name": "main"})).await.unwrap_err();
        assert!(!why.contains("unsupported"), "{tool} says why it does not apply: {why}");
    }
    let run = call(&wb, "eval", json!({"form": "(load \"tests/run.ss\")"})).await.unwrap();
    assert!(run.contains("All tests passed."), "run_tests's advice works: {run}");

    match manual(&wb, "fluid-let", "").await {
        Some(pages) => assert_eq!(pages, ["https://cisco.github.io/ChezScheme/csug10.0/binding.html#./binding:s19"]),
        None => eprintln!("skipped the manual: the Chez Scheme User's Guide cannot be reached"),
    }
    wb.stop().await;
}

#[tokio::test]
async fn an_akku_tree_comes_from_the_index() {
    if !find_chez().is_file() {
        return eprintln!("skipped: Chez Scheme is not installed");
    }
    let manifest = "(akku-package (\"app\" \"0.1.0\")\n  (depends ((srfi 1) \"^0.1.3\")))\n";
    let (wb, _) = open("akku-tree", &[("main.ss", "(display 1)\n"), ("Akku.manifest", manifest)]).await;
    let Response::Dependencies { deps } = wb.handle(Request::Dependencies { names: vec![] }).await.unwrap() else { panic!() };
    assert_eq!(deps[0].name, "(srfi 1)", "a name in parentheses reads as written");
    assert_eq!((deps[0].installed, deps[0].installed_version.as_str()), (false, ""), "nothing is installed yet");
    let Response::PackageCatalogs { catalogs } = wb.handle(Request::PackageCatalogs).await.unwrap() else { panic!() };
    assert!(catalogs.is_empty());
    wb.stop().await;

    // Akku.lock names the archive Akku installed, and the version is in its file name.
    let lock = "#!r6rs\n(import (akku format lockfile))\n(projects\n ((name (srfi 1)) (location (url \"https://archive.akkuscm.org/archive/pkg/c/chez-srfi_0.0.0-akku.291.5219353_repack.tar.xz\")) (content (sha256 \"00\"))))\n";
    let (wb, _) = open("akku-lock", &[("main.ss", "(display 1)\n"), ("Akku.manifest", manifest), ("Akku.lock", lock), (".akku/lib/README", "")]).await;
    let Response::Dependencies { deps } = wb.handle(Request::Dependencies { names: vec![] }).await.unwrap() else { panic!() };
    assert_eq!((deps[0].installed, deps[0].installed_version.as_str()), (true, "0.0.0-akku.291.5219353"), "{deps:?}");
    wb.stop().await;
    let (wb, _) = open("akku-tree", &[("main.ss", "(display 1)\n"), ("Akku.manifest", manifest)]).await;
    match wb.handle(Request::DependencyTree).await.unwrap() {
        Response::DependencyTree { roots: Some(roots) } => {
            assert_eq!(roots[0].name, "(srfi 1)");
            let children: Vec<&str> = roots[0].children.iter().map(|c| c.name.as_str()).collect();
            assert!(children.contains(&"chez-srfi"), "{children:?}");
        }
        Response::DependencyTree { roots: None } => eprintln!("skipped: the Akku index cannot be reached"),
        other => panic!("{other:?}"),
    }
    wb.stop().await;
}
