//! The Chez Scheme server against a real Chez. Each test skips when Chez is not installed.

use std::path::PathBuf;
use std::time::{Duration, Instant};
use zparen_core::ops::{AutodocArg, CursorMarker, Op, Reply};
use zparen_core::session::{find_chez, Runtime, Session, SessionConfig};
use zparen_core::swank::{Connection, Event};
use zparen_core::workbench::{Request, Response, SessionState, Workbench};

fn config() -> Option<SessionConfig> {
    if !find_chez().is_file() {
        eprintln!("skipped: Chez Scheme is not installed");
        return None;
    }
    let mut cfg = SessionConfig::new(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../resources"));
    cfg.runtime = Runtime::Chez;
    Some(cfg)
}

async fn run(conn: &Connection, op: Op) -> Reply {
    tokio::time::timeout(Duration::from_secs(10), op.run(conn)).await.expect("Chez answers").expect("request succeeds")
}

fn eval(form: &str) -> Op {
    Op::Eval { form: form.into(), package: "CL-USER".into() }
}

fn token(t: &str) -> AutodocArg {
    AutodocArg::Token(t.into())
}

fn cursor() -> AutodocArg {
    AutodocArg::Cursor(CursorMarker { cursor: true })
}

#[tokio::test]
async fn chez_answers_each_request_of_the_swank_subset() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("chez starts");
    let c = &s.conn;
    let mut events = c.subscribe();

    assert_eq!(run(c, eval("(begin (display \"hi\") (+ 1 2))")).await, Reply::Evaluated { output: "hi".into(), value: "3".into() });

    run(c, Op::ReplEval { input: "(define (area w h) (* w h)) (display \"é\") (area 2 3)".into(), package: "CL-USER".into() }).await;
    let mut printed = Vec::new();
    while let Ok(Ok(Event::Output { text, target })) = tokio::time::timeout(Duration::from_millis(200), events.recv()).await {
        printed.push((text, target));
    }
    assert_eq!(printed, vec![("é".to_string(), None), ("6\n".to_string(), Some("repl-result".to_string()))]);

    let dir = std::env::temp_dir().join(format!("zparen-chez-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("shapes.ss");
    std::fs::write(&file, ";; shapes\n(define (square x)\n  (* x x))\n").unwrap();
    run(c, Op::LoadFile { path: file.display().to_string() }).await;
    assert_eq!(run(c, eval("(square 4)")).await, Reply::Evaluated { output: String::new(), value: "16".into() });
    std::fs::write(&file, ";; shapes\n(define (square x)\n  (* x x x))\n").unwrap();
    let compiled = run(c, Op::CompileFile { path: file.display().to_string(), load: true }).await;
    assert!(matches!(compiled, Reply::Compiled { success: true, .. }), "{compiled:?}");
    assert_eq!(run(c, eval("(square 2)")).await, Reply::Evaluated { output: String::new(), value: "8".into() }, "compiling a file loads it");

    let compiled = run(
        c,
        Op::CompileForm { form: "(define (cube x) (* x x x))".into(), package: "CL-USER".into(), buffer: "shapes.ss".into(), file: Some(file.display().to_string()), offset: 30 },
    )
    .await;
    assert!(matches!(compiled, Reply::Compiled { success: true, .. }), "{compiled:?}");

    let Reply::Definitions { items } = run(c, Op::FindDefinitions { name: "square".into(), package: "CL-USER".into() }).await else { panic!() };
    let at = items[0].location.as_ref().unwrap();
    assert_eq!((at.file.as_deref(), at.offset), (Some(file.display().to_string().as_str()), Some(10)), "square is defined after the comment line");
    let Reply::Definitions { items } = run(c, Op::FindDefinitions { name: "cube".into(), package: "CL-USER".into() }).await else { panic!() };
    assert_eq!(items[0].location.as_ref().unwrap().offset, Some(30), "a compiled form is found where the buffer had it");

    assert_eq!(run(c, eval("(define (twice x) (* 2 x))")).await, Reply::Evaluated { output: String::new(), value: "twice".into() }, "a definition shows its name");
    assert_eq!(run(c, eval("(display \"\")")).await, Reply::Evaluated { output: String::new(), value: "; No value".into() });

    let Reply::Completions { items } = run(c, Op::Complete { prefix: "squ".into(), package: "CL-USER".into(), form: None }).await else { panic!() };
    assert_eq!(items[0].label, "square");
    assert_eq!(items[0].arglist.as_deref(), Some("(square x)"));
    let Reply::Completions { items } = run(c, Op::Complete { prefix: "%zparen".into(), package: "CL-USER".into(), form: None }).await else { panic!() };
    assert!(items.is_empty(), "the server's own names are hidden: {items:?}");

    let doc = run(c, Op::Autodoc { form: vec![token("area"), token("2"), token(""), cursor()], package: "CL-USER".into() }).await;
    let Reply::Arglist { text, active: Some(span) } = doc else { panic!("{doc:?}") };
    assert_eq!((text.as_str(), &text[span.start..span.end]), ("(area w h)", "h"));

    let Reply::Text { text } = run(c, Op::Describe { symbol: "area".into(), package: "CL-USER".into() }).await else { panic!() };
    assert!(text.contains("procedure") && text.contains("(area w h)"), "{text}");

    let Reply::Text { text } = run(c, Op::Macroexpand { form: "(when (> 1 0) 'yes)".into(), package: "CL-USER".into(), all: true }).await else { panic!() };
    assert!(text.starts_with("(if"), "{text}");

    let names = ["define", "when", "car", "area", "nope"].map(String::from).to_vec();
    let Reply::Names { items } = run(c, Op::ClassifySymbols { names, package: "CL-USER".into() }).await else { panic!() };
    assert_eq!(items, ["special", "macro", "function", "function", ""]);

    let big = tokio::time::timeout(Duration::from_secs(30), eval("(make-string 17000000 #\\a)").run(c)).await.expect("a reply too large for Swank still gets an answer");
    assert!(big.is_err(), "{big:?}");

    let checked = run(c, Op::CheckText { text: "(define (g x) x)\n(oops".into(), package: "CL-USER".into(), file: None }).await;
    let Reply::Compiled { success: false, notes, .. } = checked else { panic!("{checked:?}") };
    assert_eq!(notes[0].location.as_ref().and_then(|l| l.offset), Some(17), "the note points at the unclosed form");

    s.stop().await;
}

#[tokio::test]
async fn a_chez_error_opens_the_debugger_with_frames_and_their_arguments() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("chez starts");
    let c = s.conn.clone();
    let mut events = c.subscribe();
    run(&c, eval("(define (f x) (car x))")).await;
    run(&c, eval("(define (g n) (let ([y (* n 2)]) (+ 1 (f y))))")).await;

    let pending = tokio::spawn({
        let c = c.clone();
        async move { eval("(g 3)").run(&c).await }
    });
    let dbg = loop {
        if let Event::Debug(d) = events.recv().await.unwrap() {
            break d;
        }
    };
    assert!(dbg.condition.contains("car") && dbg.condition.contains("6"), "{}", dbg.condition);
    assert_eq!(dbg.frames.iter().map(|f| f.description.as_str()).collect::<Vec<_>>(), ["(f 6)", "(g 3)"], "a tail call to car keeps f's frame");
    assert_eq!(dbg.restarts.len(), 1);
    let thread = dbg.thread;

    let Reply::Locals { items } = run(&c, Op::FrameLocals { thread, frame: 1 }).await else { panic!() };
    assert_eq!((items[0].name.as_str(), items[0].value.as_str()), ("n", "3"));
    let Reply::Text { text } = run(&c, Op::EvalInFrame { thread, frame: 1, form: "(* n 100)".into(), package: "CL-USER".into() }).await else { panic!() };
    assert_eq!(text, "300");
    let Reply::Frames { items } = run(&c, Op::Backtrace { thread, start: 1, end: 10 }).await else { panic!() };
    assert_eq!(items[0].description, "(g 3)");

    let _ = Op::InvokeRestart { thread, level: dbg.level, index: 0 }.run(&c).await;
    let aborted = tokio::time::timeout(Duration::from_secs(5), pending).await.expect("the request returns").unwrap();
    assert!(aborted.is_err(), "the aborted request fails: {aborted:?}");
    assert_eq!(run(&c, eval("(+ 1 2)")).await, Reply::Evaluated { output: String::new(), value: "3".into() }, "the session still answers");

    let loop_done = run(&c, eval("(let loop ([n 1000000]) (if (= n 0) 'done (loop (- n 1))))")).await;
    assert_eq!(loop_done, Reply::Evaluated { output: String::new(), value: "done".into() });
    run(&c, eval("(define (count n) (if (= n 0) 'done (count (- n 1))))")).await;
    assert_eq!(run(&c, eval("(count 10000000)")).await, Reply::Evaluated { output: String::new(), value: "done".into() }, "a tail-recursive define runs in constant space");
    s.stop().await;
}

#[tokio::test]
async fn ten_thousand_printed_lines_all_arrive() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("chez starts");
    let mut events = s.conn.subscribe();
    let form = r#"(let loop ([i 0]) (when (< i 10000) (display "line ") (display i) (newline) (loop (+ i 1))))"#;
    run(&s.conn, Op::ReplEval { input: form.into(), package: "CL-USER".into() }).await;
    let mut text = String::new();
    while let Ok(Ok(Event::Output { text: t, .. })) = tokio::time::timeout(Duration::from_millis(500), events.recv()).await {
        text.push_str(&t);
    }
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 10_000);
    assert!(lines.iter().enumerate().all(|(i, l)| *l == format!("line {i}")), "every line arrives in order");
    assert_eq!(run(&s.conn, eval("'still-here")).await, Reply::Evaluated { output: String::new(), value: "still-here".into() });
    s.stop().await;
}

#[tokio::test]
async fn chez_is_ready_within_a_second_and_answers_within_20_ms() {
    let Some(cfg) = config() else { return };
    let mut starts = Vec::new();
    let mut trips = Vec::new();
    for _ in 0..5 {
        let t = Instant::now();
        let s = Session::start(&cfg).await.expect("chez starts");
        starts.push(t.elapsed());
        let t = Instant::now();
        run(&s.conn, eval("(+ 1 2)")).await;
        trips.push(t.elapsed());
        s.stop().await;
    }
    starts.sort();
    trips.sort();
    eprintln!("chez start median {:?}, (+ 1 2) median {:?}", starts[2], trips[2]);
    assert!(starts[2] < Duration::from_secs(1), "{starts:?}");
    assert!(trips[2] < Duration::from_millis(20), "{trips:?}");
}

#[tokio::test]
async fn a_chez_project_starts_chez() {
    let Some(_) = config() else { return };
    let root = std::env::temp_dir().join(format!("zparen-chez-project-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("main.ss"), "(define (hello) 'hi)\n").unwrap();
    let wb = Workbench::new(SessionConfig::new(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../resources")));
    wb.handle(Request::OpenProject { root: root.display().to_string() }).await.unwrap();
    wb.handle(Request::StartSession).await.unwrap();
    let state = wb.status().await.session;
    let SessionState::Ready { version, image, .. } = state else { panic!("{state:?}") };
    assert!(version.starts_with("Chez Scheme Version"), "{version}");
    assert!(!image);
    let Response::Lisp { reply } = wb.handle(Request::Lisp { op: eval("(current-directory)") }).await.unwrap() else { panic!() };
    let Reply::Evaluated { value, .. } = reply else { panic!() };
    assert!(value.contains("zparen-chez-project"), "Chez runs in the project folder: {value}");
    wb.stop().await;
}

#[tokio::test]
async fn the_mcp_eval_tool_shows_a_chez_error_with_its_frame_and_arguments() {
    let Some(_) = config() else { return };
    let root = std::env::temp_dir().join(format!("zparen-chez-mcp-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("main.ss"), "").unwrap();
    let wb = Workbench::new(SessionConfig::new(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../resources")));
    wb.handle(Request::OpenProject { root: root.display().to_string() }).await.unwrap();
    let tool = |name: &'static str, args: serde_json::Value| {
        let wb = wb.clone();
        async move { zparen_core::tools::call(&wb, name, args).await }
    };
    tool("eval", serde_json::json!({"form": "(define (f x) (car x))"})).await.unwrap();
    let stopped = tool("eval", serde_json::json!({"form": "(f 5)"})).await.unwrap_err();
    assert!(stopped.contains("5 is not a pair") && stopped.contains("0: (f 5)"), "{stopped}");
    let state = tool("debugger_state", serde_json::json!({})).await.unwrap();
    assert!(state.contains("0: (f 5)") && state.contains("x = 5"), "{state}");
    tool("invoke_restart", serde_json::json!({"restart": 0})).await.unwrap();
    assert_eq!(tool("eval", serde_json::json!({"form": "(+ 1 2)"})).await.unwrap(), "Values:\n3");
    wb.stop().await;
}

async fn next_debug(events: &mut tokio::sync::broadcast::Receiver<Event>) -> zparen_core::swank::Debugger {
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
async fn an_import_of_rnrs_keeps_the_debugger_frames() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("chez starts");
    let c = s.conn.clone();
    let mut events = c.subscribe();
    run(&c, Op::ReplEval { input: "(import (rnrs))".into(), package: "CL-USER".into() }).await;
    run(&c, eval("(define (f x) (car x))")).await;
    let pending = tokio::spawn({
        let c = c.clone();
        async move { eval("(f 5)").run(&c).await }
    });
    let dbg = next_debug(&mut events).await;
    assert_eq!(dbg.frames.iter().map(|f| f.description.as_str()).collect::<Vec<_>>(), ["(f 5)"]);
    let _ = Op::InvokeRestart { thread: dbg.thread, level: dbg.level, index: 0 }.run(&c).await;
    let _ = pending.await;

    run(&c, Op::ReplEval { input: "(library (mine) (export define) (import (except (chezscheme) define)) (define-syntax define (syntax-rules () [(_ n e) 'mine])))".into(), package: "CL-USER".into() }).await;
    run(&c, Op::ReplEval { input: "(import (mine))".into(), package: "CL-USER".into() }).await;
    assert_eq!(run(&c, eval("(define x 1)")).await, Reply::Evaluated { output: String::new(), value: "mine".into() }, "an imported define of the user's own stays");
    s.stop().await;
}

#[tokio::test]
async fn an_interrupt_stops_a_running_evaluation() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("chez starts");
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
        assert!(dbg.condition.contains("Interrupted"), "round {round}: {}", dbg.condition);
        assert!(dbg.frames[0].description.starts_with("(spin "), "{:?}", dbg.frames);
        let _ = Op::InvokeRestart { thread: dbg.thread, level: dbg.level, index: 0 }.run(&c).await;
        let aborted = tokio::time::timeout(Duration::from_secs(5), pending).await.expect("the request returns").unwrap();
        assert!(aborted.is_err());
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    Op::Interrupt.run(&c).await.unwrap();
    assert_eq!(run(&c, eval("(+ 1 2)")).await, Reply::Evaluated { output: String::new(), value: "3".into() }, "an interrupt while idle stops nothing later");
    s.stop().await;
}

#[test]
fn the_chez_server_exits_when_its_input_closes() {
    if !find_chez().is_file() {
        return;
    }
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../resources/scheme/chez/zparen.ss");
    let mut child = std::process::Command::new(find_chez()).arg("--script").arg(script).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).spawn().unwrap();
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

#[tokio::test]
async fn a_chez_project_imports_libraries_from_src_and_akku() {
    let Some(_) = config() else { return };
    let root = std::env::temp_dir().join(format!("zparen-chez-libs-{}", std::process::id()));
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::create_dir_all(root.join(".akku/lib")).unwrap();
    std::fs::write(root.join("src/shapes.sls"), "(library (shapes) (export area) (import (rnrs)) (define (area w h) (* w h)))\n").unwrap();
    std::fs::write(root.join(".akku/lib/greeting.sls"), "(library (greeting) (export hello) (import (rnrs)) (define (hello) \"hi\"))\n").unwrap();
    std::fs::write(root.join("main.ss"), "(import (rnrs) (shapes) (greeting))\n").unwrap();
    std::fs::write(
        root.join("Akku.manifest"),
        "#!r6rs\n(import (akku format manifest))\n(akku-package (\"libs\" \"0.1.0\")\n  (synopsis \"x\")\n  (depends (\"chez-srfi\" \"^0.0.0\"))\n  (depends/dev (\"srfi-64\" \"^1.0.0\")))\n",
    )
    .unwrap();
    std::fs::write(root.join("Akku.lock"), "(import (akku format lockfile))\n(projects ((name \"chez-srfi\") (location (git \"x\"))))\n").unwrap();
    let wb = Workbench::new(SessionConfig::new(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../resources")));
    wb.handle(Request::OpenProject { root: root.display().to_string() }).await.unwrap();
    wb.handle(Request::StartSession).await.unwrap();
    let path = root.join("main.ss").display().to_string();
    wb.handle(Request::Lisp { op: Op::LoadFile { path } }).await.unwrap();
    let Response::Lisp { reply } = wb.handle(Request::Lisp { op: eval("(list (area 2 3) (hello))") }).await.unwrap() else { panic!() };
    assert_eq!(reply, Reply::Evaluated { output: String::new(), value: "(6 \"hi\")".into() }, "libraries in src/ and .akku/lib import");
    let Response::Dependencies { deps } = wb.handle(Request::Dependencies { names: vec![] }).await.unwrap() else { panic!() };
    let listed: Vec<(&str, &str, bool)> = deps.iter().map(|d| (d.name.as_str(), d.version.as_str(), d.installed)).collect();
    assert_eq!(listed, [("chez-srfi", "^0.0.0", true), ("srfi-64", "^1.0.0", false)]);
    if !zparen_core::session::find_program(Some("ZPAREN_AKKU"), &["akku"]).is_file() {
        let missing = wb.handle(Request::InstallDeps).await.unwrap_err();
        assert!(missing.contains("https://akkuscm.org"), "{missing}");
    }
    wb.stop().await;
}

#[tokio::test]
async fn the_chez_path_comes_from_the_settings() {
    let Some(_) = config() else { return };
    let root = std::env::temp_dir().join(format!("zparen-chez-path-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join(if "chez" == "chez" { "main.ss" } else { "main.rkt" }), "").unwrap();
    let mut cfg = SessionConfig::new(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../resources"));
    // Options are saved in the data folder, so the test uses its own.
    cfg.data_dir = root.join("data");
    let wb = Workbench::new(cfg);
    let mut options = zparen_core::workbench::LispOptions::default();
    options.chez = "/no/such/chez".into();
    wb.handle(Request::SetLispOptions { options: options.clone() }).await.unwrap();
    let _ = wb.handle(Request::OpenProject { root: root.display().to_string() }).await;
    let state = wb.status().await.session;
    let SessionState::Failed { message } = state else { panic!("{state:?}") };
    assert!(message.contains("/no/such/chez") && message.contains("Settings ▸ Lisp") && message.contains("install"), "{message}");

    options.chez = find_chez().display().to_string();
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
async fn chez_steps_into_macros_one_at_a_time() {
    let Some(cfg) = config() else { return };
    let s = Session::start(&cfg).await.expect("chez starts");
    let c = &s.conn;
    let step = |form: &str| Op::Macrostep { form: form.into(), package: "CL-USER".into() };
    run(c, eval("(define-syntax swap! (syntax-rules () [(_ a b) (let ([t a]) (set! a b) (set! b t))]))")).await;

    let Reply::Expansion { text, macros } = run(c, step("(when (> x 0) (swap! x y) '(swap! not code) \"😀\" (unless z 1))")).await else { panic!() };
    assert_eq!(text, "(if (> x 0)\n    (begin (swap! x y) '(swap! not code) \"😀\" (unless z 1)))", "when expands one step, and the forms inside stay");
    assert_eq!(spots(&text, &macros), ["(swap! x", "(unless "], "quoted data is not code, and offsets count UTF-16 units");

    let Reply::Expansion { text, macros } = run(c, step("(swap! p q)")).await else { panic!() };
    assert_eq!(text, "(let ([t p]) (set! p q) (set! q t))", "a user macro steps through its transformer");
    assert!(macros.is_empty(), "let and set! are core forms: {macros:?}");

    let not_macro = Reply::Text { text: "Not a macro form".into() };
    assert_eq!(run(c, step("(let ([a 1]) a)")).await, not_macro, "a core form has no transformer to call");
    assert_eq!(run(c, step("(display 1)")).await, not_macro);
    assert_eq!(run(c, step("(define (f) 1)")).await, not_macro, "the debug define is not shown as a macro");
    assert_eq!(run(c, step("(define-record-type point (fields x y))")).await, Reply::Text { text: "Chez cannot expand define-record-type one step".into() });
    let Reply::Text { text } = run(c, step("(swap! p)")).await else { panic!() };
    assert!(text.contains("invalid syntax"), "a bad use says why: {text}");
}
