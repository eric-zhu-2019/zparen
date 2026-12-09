//! The Racket server against a real Racket. Each test skips when Racket is not installed.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use zparen_core::ops::{AutodocArg, CursorMarker, Op, Reply};
use zparen_core::session::{find_racket, Runtime, Session, SessionConfig};
use zparen_core::swank::{Connection, Debugger, Event};
use zparen_core::workbench::{Request, Response, SessionState, Workbench};

fn resources() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../resources")
}

fn config() -> Option<SessionConfig> {
    if !find_racket().is_file() {
        eprintln!("skipped: Racket is not installed");
        return None;
    }
    let mut cfg = SessionConfig::new(resources());
    cfg.runtime = Runtime::Racket;
    Some(cfg)
}

async fn run(conn: &Connection, op: Op) -> Reply {
    tokio::time::timeout(Duration::from_secs(20), op.run(conn)).await.expect("Racket answers").expect("request succeeds")
}

fn eval(form: &str) -> Op {
    Op::Eval { form: form.into(), package: "CL-USER".into() }
}

fn repl(input: &str) -> Op {
    Op::ReplEval { input: input.into(), package: "CL-USER".into() }
}

fn value(v: &str) -> Reply {
    Reply::Evaluated { output: String::new(), value: v.into() }
}

const MAIN: &str = "#lang racket/base\n;; main\n(provide greet)\n(define (secret n #:scale [k 2]) (* n k))\n(define (greet who) (string-append \"Hello, \" who \"!\"))\n(module+ main (displayln (greet \"world\")))\n";

fn project(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("zparen-racket-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("main.rkt"), MAIN).unwrap();
    root
}

fn main_rkt(root: &Path) -> String {
    root.join("main.rkt").display().to_string()
}

async fn next_debug(events: &mut tokio::sync::broadcast::Receiver<Event>) -> Debugger {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Event::Debug(d) = events.recv().await.unwrap() {
                break d;
            }
        }
    })
    .await
    .expect("the debugger opens")
}

#[tokio::test]
async fn racket_answers_each_request_of_the_swank_subset() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("racket starts");
    let c = &s.conn;
    let mut events = c.subscribe();
    let root = project("subset");
    let main = main_rkt(&root);

    assert_eq!(run(c, eval("(begin (display \"hi\") (+ 1 2))")).await, Reply::Evaluated { output: "hi".into(), value: "3".into() });
    assert_eq!(run(c, eval("(list 1 \"a\" 'b)")).await, value("'(1 \"a\" b)"), "values print as Racket's REPL prints them");
    assert_eq!(run(c, eval("(define (twice x) (* 2 x))")).await, value("twice"), "a definition shows its name");
    assert_eq!(run(c, eval("(void)")).await, value("; No value"));

    run(c, Op::LoadFile { path: main.clone() }).await;
    let mut printed = String::new();
    let mut package = None;
    while let Ok(Ok(e)) = tokio::time::timeout(Duration::from_millis(300), events.recv()).await {
        match e {
            Event::Output { text, .. } => printed.push_str(&text),
            Event::NewPackage { name, .. } => package = Some(name),
            _ => {}
        }
    }
    assert_eq!(printed, "Hello, world!\n", "loading a module runs its main submodule");
    let main_path = std::fs::canonicalize(&main).unwrap();
    assert_eq!(package.map(|p| std::fs::canonicalize(p).unwrap()), Some(main_path), "the REPL's package is the module it is in");
    run(c, repl("(secret 21)")).await;
    let mut printed = Vec::new();
    while let Ok(Ok(Event::Output { text, target })) = tokio::time::timeout(Duration::from_millis(300), events.recv()).await {
        printed.push((text, target));
    }
    assert_eq!(printed, vec![("42\n".to_string(), Some("repl-result".to_string()))], "the REPL evaluates in the loaded module, so its private functions answer");

    let compiled = run(c, Op::CompileForm { form: "(define (secret n) (* n 10))".into(), package: main.clone(), buffer: "main.rkt".into(), file: Some(main.clone()), offset: 0 }).await;
    assert!(matches!(compiled, Reply::Compiled { success: true, .. }), "{compiled:?}");
    assert_eq!(run(c, Op::Eval { form: "(secret 2)".into(), package: main.clone() }).await, value("20"), "a form from the file changes the module's definition");

    let Reply::Definitions { items } = run(c, Op::FindDefinitions { name: "greet".into(), package: main.clone() }).await else { panic!() };
    let at = items[0].location.as_ref().unwrap();
    assert_eq!((at.file.as_deref(), at.offset), (Some(main.as_str()), Some(MAIN.find("(define (greet").unwrap() as i64)));

    let Reply::Completions { items } = run(c, Op::Complete { prefix: "secr".into(), package: main.clone(), form: None }).await else { panic!() };
    assert_eq!(items[0].label, "secret");
    let Reply::Completions { items } = run(c, Op::Complete { prefix: "string-app".into(), package: main.clone(), form: None }).await else { panic!() };
    assert_eq!(items[0].label, "string-append");

    let token = |t: &str| AutodocArg::Token(t.into());
    let cursor = AutodocArg::Cursor(CursorMarker { cursor: true });
    run(c, eval("(define (area w h) (* w h))")).await;
    let doc = run(c, Op::Autodoc { form: vec![token("area"), token("2"), token(""), cursor], package: "CL-USER".into() }).await;
    let Reply::Arglist { text, active: Some(span) } = doc else { panic!("{doc:?}") };
    assert_eq!((text.as_str(), &text[span.start..span.end]), ("(area w h)", "h"));

    let Reply::Text { text } = run(c, Op::Describe { symbol: "greet".into(), package: main.clone() }).await else { panic!() };
    assert!(text.contains("procedure") && text.contains("(greet who)"), "{text}");
    let Reply::Text { text } = run(c, Op::Describe { symbol: "string-split".into(), package: "CL-USER".into() }).await else { panic!() };
    assert_eq!(text, "string-split is not defined.", "the REPL's module is racket/base, which has no string-split");
    let Reply::Text { text } = run(c, Op::Describe { symbol: "sort".into(), package: "CL-USER".into() }).await else { panic!() };
    assert!(text.contains("#:key"), "keywords show: {text}");

    let Reply::Text { text } = run(c, Op::Macroexpand { form: "(when (> 1 0) 'yes)".into(), package: "CL-USER".into(), all: false }).await else { panic!() };
    assert!(text.starts_with("(if"), "{text}");

    let names = ["define", "when", "car", "greet", "nope"].map(String::from).to_vec();
    let Reply::Names { items } = run(c, Op::ClassifySymbols { names, package: main.clone() }).await else { panic!() };
    assert_eq!(items, ["special", "macro", "function", "function", ""]);

    let checked = run(c, Op::CheckText { text: "(define (g x) x)\n(oops".into(), package: "CL-USER".into(), file: None }).await;
    let Reply::Compiled { success: false, notes, .. } = checked else { panic!("{checked:?}") };
    assert_eq!(notes[0].location.as_ref().and_then(|l| l.offset), Some(17), "the note points at the unclosed form");
    assert!(!notes[0].message.starts_with("check:"), "{}", notes[0].message);

    let big = tokio::time::timeout(Duration::from_secs(30), eval("(make-string 17000000 #\\a)").run(c)).await.expect("a reply too large for Swank still gets an answer");
    assert!(big.is_err(), "{big:?}");
    s.stop().await;
}

#[tokio::test]
async fn an_editor_form_runs_in_its_file_module_even_before_the_file_is_loaded() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("racket starts");
    let mut events = s.conn.subscribe();
    let root = project("unloaded");
    let main = main_rkt(&root);
    assert_eq!(run(&s.conn, Op::Eval { form: "(secret 5 #:scale 3)".into(), package: main }).await, value("15"));
    let mut printed = String::new();
    while let Ok(Ok(Event::Output { text, .. })) = tokio::time::timeout(Duration::from_millis(300), events.recv()).await {
        printed.push_str(&text);
    }
    assert_eq!(printed, "", "evaluating one form does not run the module's main submodule");
    s.stop().await;
}

#[tokio::test]
async fn a_racket_error_opens_the_debugger_with_its_message_and_context() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("racket starts");
    let c = s.conn.clone();
    let mut events = c.subscribe();
    let root = project("error");
    std::fs::write(root.join("main.rkt"), "#lang racket/base\n(define (f x) (+ 1 (car x)))\n(define (g n) (f (* n 2)))\n").unwrap();
    run(&c, Op::LoadFile { path: main_rkt(&root) }).await;

    let pending = tokio::spawn({
        let c = c.clone();
        async move { eval("(g 3)").run(&c).await }
    });
    let dbg = next_debug(&mut events).await;
    assert!(dbg.condition.contains("car") && dbg.condition.contains("6"), "{}", dbg.condition);
    assert!(dbg.condition_type.contains("exn:fail:contract"), "{}", dbg.condition_type);
    // Without errortrace, Racket CS names only the module's top level as the context.
    assert!(dbg.frames.iter().any(|f| f.description.starts_with("body of main.rkt")), "the context names the file: {:?}", dbg.frames);
    assert!(dbg.frames.iter().all(|f| !f.description.contains("zparen.rkt")), "the server's own frames are left out: {:?}", dbg.frames);
    assert_eq!(dbg.restarts.len(), 1);

    let Reply::Locals { items } = run(&c, Op::FrameLocals { thread: dbg.thread, frame: 0 }).await else { panic!() };
    assert!(items.is_empty(), "Racket keeps no frame variables");
    let Reply::Text { text } = run(&c, Op::EvalInFrame { thread: dbg.thread, frame: 0, form: "(+ 1 2)".into(), package: "CL-USER".into() }).await else { panic!() };
    assert_eq!(text, "3");

    let _ = Op::InvokeRestart { thread: dbg.thread, level: dbg.level, index: 0 }.run(&c).await;
    let aborted = tokio::time::timeout(Duration::from_secs(5), pending).await.expect("the request returns").unwrap();
    assert!(aborted.is_err(), "the aborted request fails: {aborted:?}");
    assert_eq!(run(&c, eval("(+ 1 2)")).await, value("3"), "the session still answers");
    s.stop().await;
}

#[tokio::test]
async fn an_interrupt_stops_a_running_racket_evaluation() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("racket starts");
    let c = s.conn.clone();
    let mut events = c.subscribe();
    run(&c, eval("(define (spin n) (spin (+ n 1)))")).await;
    for round in 0..2 {
        let pending = tokio::spawn({
            let c = c.clone();
            async move { eval("(spin 0)").run(&c).await }
        });
        tokio::time::sleep(Duration::from_millis(200)).await;
        Op::Interrupt.run(&c).await.unwrap();
        let dbg = next_debug(&mut events).await;
        assert!(dbg.condition.contains("break"), "round {round}: {}", dbg.condition);
        let _ = Op::InvokeRestart { thread: dbg.thread, level: dbg.level, index: 0 }.run(&c).await;
        let aborted = tokio::time::timeout(Duration::from_secs(5), pending).await.expect("the request returns").unwrap();
        assert!(aborted.is_err());
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    Op::Interrupt.run(&c).await.unwrap();
    assert_eq!(run(&c, eval("(+ 1 2)")).await, value("3"), "an interrupt while idle stops nothing later");
    s.stop().await;
}

#[tokio::test]
async fn ten_thousand_printed_lines_all_arrive_from_racket() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("racket starts");
    let mut events = s.conn.subscribe();
    run(&s.conn, repl("(for ([i 10000]) (printf \"line ~a\\n\" i))")).await;
    let mut text = String::new();
    while let Ok(Ok(Event::Output { text: t, .. })) = tokio::time::timeout(Duration::from_millis(500), events.recv()).await {
        text.push_str(&t);
    }
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 10_000);
    assert!(lines.iter().enumerate().all(|(i, l)| *l == format!("line {i}")), "every line arrives in order");
    s.stop().await;
}

#[tokio::test]
async fn racket_is_ready_within_3_seconds_and_answers_within_20_ms() {
    let Some(cfg) = config() else { return };
    let mut starts = Vec::new();
    let mut trips = Vec::new();
    for _ in 0..5 {
        let t = Instant::now();
        let s = Session::start(&cfg).await.expect("racket starts");
        starts.push(t.elapsed());
        let t = Instant::now();
        run(&s.conn, eval("(+ 1 2)")).await;
        trips.push(t.elapsed());
        s.stop().await;
    }
    starts.sort();
    trips.sort();
    eprintln!("racket start median {:?}, (+ 1 2) median {:?}", starts[2], trips[2]);
    assert!(starts[2] < Duration::from_secs(3), "{starts:?}");
    assert!(trips[2] < Duration::from_millis(20), "{trips:?}");
}

#[tokio::test]
async fn a_racket_project_starts_racket_in_its_folder() {
    let Some(_) = config() else { return };
    let root = project("workbench");
    let wb = Workbench::new(SessionConfig::new(resources()));
    wb.handle(Request::OpenProject { root: root.display().to_string() }).await.unwrap();
    wb.handle(Request::StartSession).await.unwrap();
    let state = wb.status().await.session;
    let SessionState::Ready { version, image, .. } = state else { panic!("{state:?}") };
    assert!(version.starts_with("Racket v"), "{version}");
    assert!(!image);
    let Response::Lisp { reply } = wb.handle(Request::Lisp { op: eval("(path->string (current-directory))") }).await.unwrap() else { panic!() };
    let Reply::Evaluated { value, .. } = reply else { panic!() };
    assert!(value.contains("zparen-racket-workbench"), "Racket runs in the project folder: {value}");
    wb.stop().await;
}

#[test]
fn the_racket_server_exits_when_its_input_closes() {
    if !find_racket().is_file() {
        return;
    }
    let script = resources().join("scheme/racket/zparen.rkt");
    let mut child = std::process::Command::new(find_racket()).arg(script).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).spawn().unwrap();
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(5) {
        if child.try_wait().unwrap().is_some() {
            return;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let _ = child.kill();
    panic!("the server still runs 5 s after stdin closed");
}

const TESTED: &str = "#lang racket/base\n(provide add)\n(define (add a b) (+ a b))\n(module+ test\n  (require rackunit)\n  (test-case \"adds\" (check-equal? (add 1 2) 3))\n  (test-case \"breaks\" (check-equal? (add 1 2) 4))\n  (check-true #t))\n";

fn package(name: &str) -> PathBuf {
    let root = project(name);
    std::fs::write(root.join("info.rkt"), "#lang info\n(define collection \"pkg\")\n(define deps '(\"base\"))\n(define build-deps '(\"rackunit-lib\" (\"zparen-no-such-package\" #:version \"1.0\")))\n").unwrap();
    std::fs::create_dir_all(root.join("tests")).unwrap();
    std::fs::write(root.join("tests/add.rkt"), TESTED).unwrap();
    root
}

#[tokio::test]
async fn a_racket_package_lists_its_dependencies_and_runs_its_tests() {
    let Some(_) = config() else { return };
    let root = package("pkg");
    let wb = Workbench::new(SessionConfig::new(resources()));
    wb.handle(Request::OpenProject { root: root.display().to_string() }).await.unwrap();
    assert_eq!(wb.status().await.project.unwrap().managers, vec![zparen_core::project::DepManager::Raco]);
    wb.handle(Request::StartSession).await.unwrap();
    let Response::Dependencies { deps } = wb.handle(Request::Dependencies { names: vec![] }).await.unwrap() else { panic!() };
    let listed: Vec<(&str, &str, bool)> = deps.iter().map(|d| (d.name.as_str(), d.version.as_str(), d.installed)).collect();
    assert_eq!(listed, [("base", "", true), ("rackunit-lib", "", true), ("zparen-no-such-package", "1.0", false)]);

    let has_rackunit = std::process::Command::new(find_racket()).args(["-l", "racket/base", "-l", "rackunit", "-e", "1"]).output().unwrap().status.success();
    let Response::Lisp { reply: Reply::Tests(run) } = wb.handle(Request::Lisp { op: Op::RunTests { system: "pkg".into() } }).await.unwrap() else { panic!() };
    if !has_rackunit {
        eprintln!("skipped the test run: rackunit is not installed");
        return wb.stop().await;
    }
    assert_eq!((run.passed, run.failed), (2, 1), "{run:?}");
    let suite = &run.tests[0];
    assert_eq!(suite.name, "tests/add.rkt".replace('/', std::path::MAIN_SEPARATOR_STR));
    let names: Vec<&str> = suite.children.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["adds", "breaks", "1 check outside a test-case"]);
    assert!(suite.children[1].message.as_deref().unwrap_or_default().contains("expected:   4"), "{:?}", suite.children[1].message);
    wb.stop().await;
}

#[tokio::test]
async fn a_module_loads_from_compiled_the_second_time() {
    let Some(cfg) = config() else { return };
    let root = project("compiled");
    let big: String = (0..400).map(|i| format!("(define (f{i} x) (for/list ([j (in-range x)]) (* j {i})))\n")).collect();
    std::fs::write(root.join("main.rkt"), format!("#lang racket\n{big}")).unwrap();
    let main = main_rkt(&root);
    let mut firsts = Vec::new();
    let mut seconds = Vec::new();
    for _ in 0..5 {
        let _ = std::fs::remove_dir_all(root.join("compiled"));
        let s = Session::start(&cfg).await.expect("racket starts");
        let t = Instant::now();
        run(&s.conn, Op::LoadFile { path: main.clone() }).await;
        firsts.push(t.elapsed());
        s.stop().await;
        let s = Session::start(&cfg).await.expect("racket starts");
        let t = Instant::now();
        run(&s.conn, Op::LoadFile { path: main.clone() }).await;
        seconds.push(t.elapsed());
        assert_eq!(run(&s.conn, eval("(f3 3)")).await, value("'(0 3 6)"), "the module answers after a compiled load");
        s.stop().await;
    }
    firsts.sort();
    seconds.sort();
    eprintln!("load with compiling median {:?}, from compiled/ median {:?}", firsts[2], seconds[2]);
    assert!(root.join("compiled").is_dir());
    assert!(seconds[2] < firsts[2], "{firsts:?} {seconds:?}");
}

#[tokio::test]
async fn the_racket_path_comes_from_the_settings() {
    let Some(_) = config() else { return };
    let root = std::env::temp_dir().join(format!("zparen-racket-path-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join(if "racket" == "chez" { "main.ss" } else { "main.rkt" }), "").unwrap();
    let mut cfg = SessionConfig::new(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../resources"));
    // Options are saved in the data folder, so the test uses its own.
    cfg.data_dir = root.join("data");
    let wb = Workbench::new(cfg);
    let mut options = zparen_core::workbench::LispOptions::default();
    options.racket = "/no/such/racket".into();
    wb.handle(Request::SetLispOptions { options: options.clone() }).await.unwrap();
    let _ = wb.handle(Request::OpenProject { root: root.display().to_string() }).await;
    let state = wb.status().await.session;
    let SessionState::Failed { message } = state else { panic!("{state:?}") };
    assert!(message.contains("/no/such/racket") && message.contains("Settings ▸ Lisp") && message.contains("install"), "{message}");

    options.racket = find_racket().display().to_string();
    wb.handle(Request::SetLispOptions { options }).await.unwrap();
    wb.handle(Request::RestartSession).await.unwrap();
    assert!(matches!(wb.status().await.session, SessionState::Ready { .. }), "{:?}", wb.status().await.session);
    wb.stop().await;
}

/// Where each macro form starts, as the form's first few characters.
fn spots(text: &str, macros: &[zparen_core::ops::MacroSpot]) -> Vec<String> {
    let units: Vec<u16> = text.encode_utf16().collect();
    macros.iter().map(|m| String::from_utf16_lossy(&units[m.start..]).chars().take(8).collect()).collect()
}

#[tokio::test]
async fn racket_steps_into_macros_one_at_a_time() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("racket starts");
    let c = &s.conn;
    let step = |form: &str, package: &str| Op::Macrostep { form: form.into(), package: package.into() };

    let Reply::Expansion { text, macros } = run(c, step("(when (> x 0) '(unless not code) \"😀\" (unless z 1))", "CL-USER")).await else { panic!() };
    assert_eq!(text, "(if (> x 0) (let-values () '(unless not code) \"😀\" (unless z 1)) (void))", "when expands one step, and the forms inside stay");
    assert_eq!(spots(&text, &macros), ["(unless "], "quoted data is not code, and offsets count UTF-16 units");

    let not_macro = Reply::Text { text: "Not a macro form".into() };
    assert_eq!(run(c, step("(display 1)", "CL-USER")).await, not_macro);
    assert_eq!(run(c, step("(define (f) 1)", "CL-USER")).await, not_macro, "a core form is not a macro form");
    let Reply::Text { text } = run(c, step("(when)", "CL-USER")).await else { panic!() };
    assert!(text.contains("bad syntax"), "a bad use says why: {text}");

    let dir = std::env::temp_dir().join(format!("zparen-racket-step-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("swap.rkt");
    std::fs::write(&file, "#lang racket/base\n(define-syntax-rule (swap! a b) (let ([t a]) (set! a b) (set! b t)))\n").unwrap();
    let module = file.display().to_string();
    assert_eq!(run(c, step("(swap! p q)", &module)).await, not_macro, "a module's macro is unknown until the module loads");
    run(c, Op::LoadFile { path: module.clone() }).await;
    let Reply::Expansion { text, .. } = run(c, step("(swap! p q)", &module)).await else { panic!() };
    assert_eq!(text, "(let ((t p)) (set! p q) (set! q t))", "the module's private macro steps in its namespace");
}

#[tokio::test]
async fn a_submodule_form_from_a_file_runs_its_body_in_the_module() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("racket starts");
    let c = &s.conn;
    let root = std::env::temp_dir().join(format!("zparen-racket-sub-{}", std::process::id()));
    std::fs::create_dir_all(root.join("tests")).unwrap();
    std::fs::write(root.join("main.rkt"), "#lang racket/base\n(provide greet)\n(define (greet n) (string-append \"Hello, \" n \"!\"))\n").unwrap();
    let test = root.join("tests/main-test.rkt");
    std::fs::write(&test, "#lang racket/base\n(define (helper) 7)\n(module+ main\n  (require \"../main.rkt\")\n  (greet \"Racket\"))\n").unwrap();
    let in_test = |form: &str| Op::Eval { form: form.into(), package: test.display().to_string() };

    assert_eq!(
        run(c, in_test("(module+ main\n  (require \"../main.rkt\")\n  (greet \"Racket\"))")).await,
        value("\"Hello, Racket!\""),
        "module+ runs its body, and its relative require reads from the module's folder"
    );
    assert_eq!(run(c, in_test("(module+ test (* (helper) 6))")).await, value("42"), "the body sees the enclosing module's definitions");
    assert_eq!(run(c, in_test("(module* sub #f (helper))")).await, value("7"));
    assert_eq!(run(c, in_test("(require \"../main.rkt\") (greet \"again\")")).await, value("\"Hello, again!\""), "a relative require outside a submodule too");

    if run(c, eval("(with-handlers ([void (lambda (_) #f)]) (dynamic-require 'rackunit #f) #t)")).await != value("#t") {
        eprintln!("skipped the failing check: rackunit is not installed");
        return;
    }
    let mut events = c.subscribe();
    run(c, in_test("(module+ test\n  (require rackunit)\n  (check-equal? (greet \"Racket\") \"Hello, Racket\"))")).await;
    let mut printed = String::new();
    while let Ok(Ok(event)) = tokio::time::timeout(Duration::from_millis(300), events.recv()).await {
        if let Event::Output { text, .. } = event {
            printed.push_str(&text);
        }
    }
    assert!(printed.contains("FAILURE") && printed.contains("\"Hello, Racket\""), "a failed check prints in the REPL: {printed:?}");
}

#[tokio::test]
async fn racket_lists_the_languages_a_lang_line_can_name() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("racket starts");
    let started = Instant::now();
    let Reply::Names { items } = run(&s.conn, Op::ListLanguages).await else { panic!("a list of names") };
    println!("{} languages in {:?}", items.len(), started.elapsed());
    for lang in ["racket", "racket/base", "info", "s-exp"] {
        assert!(items.iter().any(|l| l == lang), "{lang} is a language: {items:?}");
    }
    assert!(!items.iter().any(|l| l.contains("private") || l == "syntax/readerr"), "only modules with a reader submodule: {items:?}");
    let mut sorted = items.clone();
    sorted.sort();
    assert_eq!(items, sorted);
}

#[tokio::test]
async fn the_docs_find_where_a_name_comes_from_and_apropos_finds_names() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("racket starts");
    let c = s.conn.clone();
    let root = project("docmodules");
    std::fs::write(root.join("main.rkt"), "#lang racket/base\n(require racket/list)\n(define (greet who) (first (list who)))\n").unwrap();
    run(&c, Op::LoadFile { path: main_rkt(&root) }).await;
    let modules = |name: &'static str| {
        let c = c.clone();
        let package = main_rkt(&root);
        async move {
            let form = zparen_core::sexp::Sexp::list([zparen_core::sexp::Sexp::sym("zparen::doc-modules"), zparen_core::sexp::Sexp::str(name)]);
            let v = c.rex(form, &package, zparen_core::swank::Thread::T).await.unwrap();
            v.items().iter().filter_map(|m| m.as_str().map(String::from)).collect::<Vec<_>>()
        }
    };
    let map = modules("map").await;
    assert_eq!(&map[..2], ["lib", "racket/base"], "map is imported from racket/base: {map:?}");
    assert!(map[2..].iter().all(|m| m.starts_with("racket/")), "then the module that defines it: {map:?}");
    assert_eq!(modules("first").await[..2], ["lib", "racket/list"]);
    assert_eq!(modules("greet").await, ["local"], "the project's own definition has no manual page");
    assert!(modules("no-such-name").await.is_empty());

    let Reply::Symbols { items } = run(&c, Op::Apropos { query: "string-app".into(), package: None }).await else { panic!() };
    let names: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
    assert!(names.contains(&"string-append"), "{names:?}");
    assert_eq!(items.iter().find(|i| i.name == "string-append").unwrap().kinds, ["function"]);
    s.stop().await;
}
