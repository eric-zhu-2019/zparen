import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as actions from "../actions";
import { activeDebugger, hasFeature, lispVersionLabel, projectLanguage, set, useStore, type State } from "../store";
import { Chat } from "./Chat";
import { DebuggerPanel } from "./Debugger";
import { DocsPanel } from "./Docs";
import { LearnPanel } from "./Learn";
import { Icon } from "./Icon";
import { EdgeHandle } from "./EdgeHandle";
import { RIGHT_WIDTH, updateSettings, useSettings } from "../settings";
import { FloatButton } from "./FloatButton";
import { usePanelInWindow, usePanelWindow } from "./panelWindow";
import { Repl } from "./Repl";
import { ProfilePanel, TestsPanel, TracePanel } from "./Tools";
import { shortcut } from "../keys";
import { displayKey, platform } from "../os";

export function Inspector() {
  const page = useStore((s) => s.inspector);
  return (
    <>
      <div className="right-header">
        <button className="icon-btn" title="Back" onClick={actions.inspectorBack}>
          <Icon name="back" />
        </button>
        <button className="icon-btn" title="Forward" onClick={actions.inspectorForward}>
          <Icon name="forward" />
        </button>
        <button className="icon-btn" title="Refresh" onClick={actions.inspectorRefresh}>
          <Icon name="refresh" />
        </button>
        <span className="title">Inspector</span>
        <FloatButton />
        <button className="icon-btn" title="Close" onClick={() => set({ right: null })}>
          <Icon name="x" size={12} />
        </button>
      </div>
      {!page ? (
        <div className="empty" style={{ padding: 20 }}>
          <div>Click a REPL result, a local in the debugger, or press {shortcut("inspect")} on a symbol to inspect it.</div>
        </div>
      ) : (
        <>
          <div className="inspector-title" data-testid="inspector-title">
            {page.title}
          </div>
          <div className="inspector-body" data-testid="inspector-body">
            {page.parts.map((p, i) =>
              p.kind === "text" ? (
                <span key={i}>{p.text}</span>
              ) : p.kind === "value" ? (
                <span key={i} className="value" onClick={() => actions.inspectPart(p.index)}>
                  {p.text}
                </span>
              ) : (
                <span key={i} className="action" onClick={() => actions.inspectorAction(p.index)}>
                  {p.text}
                </span>
              ),
            )}
          </div>
        </>
      )}
    </>
  );
}

type RightView = Exclude<State["right"], null>;

const RIGHT_NAMES: Record<RightView, string> = { learn: "Learn", docs: "Docs", inspector: "Inspector", assistant: "Assistant" };

function RightView({ view }: { view: RightView }) {
  return view === "inspector" ? <Inspector /> : view === "docs" ? <DocsPanel /> : view === "learn" ? <LearnPanel /> : <Chat />;
}

/**
 * The right panel shows one view at a time. Each view opened stays, hidden,
 * behind a tab, so going back to it finds it as it was: the lesson, the
 * scroll position and the text being typed.
 *
 * It shows at the main window's right edge, or in a window of its own.
 */
export function RightPanel() {
  const right = useStore((s) => s.right);
  const opened = useStore((s) => s.rightOpened);
  const rightWidth = useSettings((s) => s.rightWidth);
  const own = usePanelInWindow();
  const win = usePanelWindow(right && own ? RIGHT_NAMES[right] : null, rightWidth);
  if (!right) return null;
  const views = opened.includes(right) ? opened : [...opened, right];
  const body = <RightViews right={right} views={views} />;
  if (own && !win.failed) return win.host ? createPortal(<div className="right windowed" data-testid="right-panel">{body}</div>, win.host) : null;
  return (
    <div className="right" data-testid="right-panel">
      <EdgeHandle
        side="left"
        label="Panel width"
        width={rightWidth}
        min={260}
        max={() => Math.min(900, window.innerWidth * 0.6)}
        fallback={RIGHT_WIDTH}
        onResize={(rightWidth) => updateSettings({ rightWidth })}
      />
      {body}
    </div>
  );
}

/** The right panel's tabs, when it has more than one view, and its views. */
function RightViews({ right, views }: { right: RightView; views: RightView[] }) {
  return (
    <>
      {views.length > 1 && (
        <div className="right-tabs" role="tablist" aria-label="Panels">
          {views.map((v) => (
            <button
              key={v}
              role="tab"
              aria-selected={v === right}
              className={`right-tab${v === right ? " selected" : ""}`}
              title={`${RIGHT_NAMES[v]} (${displayKey("Ctrl-Tab")} for the next)`}
              onClick={() => set({ right: v })}
            >
              {RIGHT_NAMES[v]}
            </button>
          ))}
        </div>
      )}
      {views.map((v) => (
        <div key={v} className="right-view" hidden={v !== right}>
          <RightView view={v} />
        </div>
      ))}
    </>
  );
}

function Output() {
  const tasks = useStore((s) => s.tasks);
  const active = useStore((s) => s.activeTask);
  const ref = useRef<HTMLDivElement>(null);
  const task = active ? tasks[active] : undefined;
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [task?.output]);
  return (
    <div className="output" ref={ref} data-testid="output">
      {!task && "Builds and dependency installs stream here."}
      {task && (
        <>
          <div style={{ color: "var(--text)", fontWeight: 600, marginBottom: 6 }}>
            {active} {task.running ? "· running…" : task.ok ? "· finished" : "· failed"}
          </div>
          {task.output}
        </>
      )}
    </div>
  );
}

const SEVERITY_ORDER = ["read-error", "error", "warning", "style-warning", "note", "redefinition"];

function Problems() {
  const notes = useStore((s) => s.notes);
  const root = useStore((s) => s.status.project?.root ?? "");
  const files = Object.entries(notes).filter(([, list]) => list.length > 0);
  if (files.length === 0) return <div className="output">{`No compiler notes. Compile a form (${shortcut("compile-form")}) or a file (${shortcut("compile-file")}) to check it.`}</div>;
  return (
    <div className="problems" data-testid="problems">
      {files.map(([path, list]) => (
        <div key={path}>
          <div className="problems-file">{path.startsWith(root) ? path.slice(root.length + 1) : path}</div>
          {[...list]
            .sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity))
            .map((n, i) => (
              <div key={i} className="problem" onClick={() => actions.navigate(path, n.location?.offset ?? 0)}>
                <span className={`severity ${n.severity}`}>{n.severity.replace("-", " ")}</span>
                <span className="message">{n.message}</span>
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}

/** Says when Lisp died or failed to start, why, and offers to start it again. */
function SessionBanner() {
  const session = useStore((s) => s.status.session);
  const runtime = useStore((s) => projectLanguage(s).runtime);
  const [details, setDetails] = useState(false);
  if (session.state !== "exited" && session.state !== "failed") return null;
  const [first, ...rest] = session.message.split("\n");
  return (
    <div className="session-banner" role="alert" data-testid="session-banner">
      <div className="session-banner-row">
        <strong>{session.state === "exited" ? `${runtime} stopped.` : `${runtime} did not start.`}</strong>
        <span className="session-banner-why">{first}</span>
        <span className="grow" />
        {rest.length > 0 && (
          <button className="btn" onClick={() => setDetails(!details)}>
            {details ? "Hide output" : "Show output"}
          </button>
        )}
        <button className="btn primary" onClick={actions.restartSession}>
          Restart {runtime}
        </button>
      </div>
      {details && <pre className="session-banner-output">{rest.join("\n")}</pre>}
    </div>
  );
}

export function BottomPanel() {
  const bottom = useStore((s) => s.bottom);
  const dbg = useStore(activeDebugger);
  const tasks = useStore((s) => s.tasks);
  const running = Object.values(tasks).some((t) => t.running);
  const problemCount = useStore((s) => Object.values(s.notes).reduce((n, list) => n + list.length, 0));
  const traced = useStore((s) => s.traces.specs.length);
  const failedTests = useStore((s) => s.tests?.run.failed ?? 0);
  const testing = useStore((s) => s.testing !== null);
  const profiling = useStore((s) => s.profiling);
  const ready = useStore((s) => s.status.session.state === "ready");
  const traceCalls = useStore((s) => s.traces.total);
  const profiled = useStore((s) => s.profile !== null);
  const tested = useStore((s) => s.tests !== null);
  const shownTask = useStore((s) => (s.activeTask ? s.tasks[s.activeTask] : undefined));
  const has = { tests: useStore((s) => hasFeature("tests", s)), trace: useStore((s) => hasFeature("trace", s)), profile: useStore((s) => hasFeature("profile", s)), threads: useStore((s) => hasFeature("threads", s)) };
  const clears: Record<State["bottom"], { title: string; can: boolean; run: () => unknown }> = {
    repl: { title: `Clear REPL (${shortcut("repl-clear")}${platform.mac ? " or ⌃L" : ""})`, can: true, run: actions.clearRepl },
    problems: { title: "Clear Problems", can: problemCount > 0, run: actions.clearProblems },
    output: { title: "Clear Output", can: !!shownTask && !shownTask.running, run: actions.clearOutput },
    tests: { title: "Clear Test Results", can: tested && !testing, run: actions.clearTests },
    trace: { title: "Clear Trace", can: traceCalls > 0, run: actions.clearTraces },
    profile: { title: "Clear Profile", can: profiled && !profiling, run: actions.clearProfile },
  };
  const clear = clears[bottom];

  return (
    <div className="bottom">
      <div className="panel-tabs">
        <button className={`panel-tab ${bottom === "repl" ? "active" : ""}`} onClick={() => set({ bottom: "repl" })}>
          REPL
          {dbg && <span className="badge">{dbg.level}</span>}
        </button>
        <button className={`panel-tab ${bottom === "problems" ? "active" : ""}`} onClick={() => set({ bottom: "problems" })}>
          Problems {problemCount > 0 && <span className="count-badge">{problemCount}</span>}
        </button>
        <button className={`panel-tab ${bottom === "output" ? "active" : ""}`} onClick={() => set({ bottom: "output" })}>
          Output {running && <span className="dot starting" />}
        </button>
        {has.tests && (
          <button className={`panel-tab ${bottom === "tests" ? "active" : ""}`} onClick={() => set({ bottom: "tests" })}>
            Tests {testing ? <span className="dot starting" /> : failedTests > 0 && <span className="count-badge failed">{failedTests}</span>}
          </button>
        )}
        {has.trace && (
          <button className={`panel-tab ${bottom === "trace" ? "active" : ""}`} onClick={() => set({ bottom: "trace" })}>
            Trace {traced > 0 && <span className="count-badge">{traced}</span>}
          </button>
        )}
        {has.profile && (
          <button className={`panel-tab ${bottom === "profile" ? "active" : ""}`} onClick={() => set({ bottom: "profile" })}>
            Profile {profiling && <span className="dot starting" />}
          </button>
        )}
        <span className="grow" />
        {bottom === "repl" && has.threads && (
          <button className="icon-btn" title="New REPL, in a thread of its own" disabled={!ready} onClick={actions.newRepl}>
            <Icon name="plus" size={12} />
          </button>
        )}
        <button className="icon-btn" title={`Interrupt (${displayKey("Ctrl-c")})`} onClick={actions.interrupt}>
          <Icon name="stop" size={11} />
        </button>
        {dbg && (
          <button className="icon-btn" title="Close the debugger, returning every stopped thread to its top level" onClick={() => void actions.closeDebuggers()}>
            <Icon name="bug" size={12} />
          </button>
        )}
        <button className="icon-btn" title={clear.title} disabled={!clear.can} onClick={clear.run}>
          <Icon name="trash" size={12} />
        </button>
      </div>
      <SessionBanner />
      <div className={`bottom-body ${bottom === "repl" && dbg ? "split" : ""}`}>
        {bottom === "repl" ? (
          <>
            <Repl />
            {dbg && <DebuggerPanel />}
          </>
        ) : bottom === "problems" ? (
          <Problems />
        ) : bottom === "tests" ? (
          <TestsPanel />
        ) : bottom === "trace" ? (
          <TracePanel />
        ) : bottom === "profile" ? (
          <ProfilePanel />
        ) : (
          <Output />
        )}
      </div>
    </div>
  );
}

export function StatusBar() {
  const status = useStore((s) => s.status.session);
  const runtime = useStore((s) => projectLanguage(s).runtime);
  const hint = useStore((s) => s.hint);
  const vimMode = useStore((s) => s.vimMode);
  const chord = useStore((s) => s.chord);
  const flashed = useStore((s) => s.flash);
  const pi = useStore((s) => s.parinfer);
  const vimOn = useSettings((s) => s.vim);
  const editing = useStore((s) => s.activeTab !== null);
  const parinferOn = useSettings((s) => s.parinfer);

  const hintView = hint && (
    <span className="hint" title={hint.text}>
      {hint.active ? (
        <>
          {hint.text.slice(0, hint.active.start)}
          <span className="active">{hint.text.slice(hint.active.start, hint.active.end)}</span>
          {hint.text.slice(hint.active.end)}
        </>
      ) : (
        hint.text
      )}
    </span>
  );

  return (
    <footer className="statusbar">
      {vimOn && editing && <span className={`mode ${vimMode.startsWith("insert") ? "insert" : ""}`}>{vimMode}</span>}
      {parinferOn && editing && pi && (
        <span title={pi.error ?? "Parinfer is keeping parens balanced"} style={{ color: pi.error ? "var(--danger)" : undefined }}>
          Parinfer: {pi.mode}
          {pi.error ? ` · ${pi.error}` : ""}
        </span>
      )}
      {chord ? (
        <span className="hint chord" data-testid="chord">
          {chord}
        </span>
      ) : flashed ? (
        <span className={`hint flash ${flashed.tone}`} data-testid="flash">
          {flashed.text}
        </span>
      ) : (
        (hintView ?? <span className="hint" />)
      )}
      <span>
        {status.state === "ready"
          ? lispVersionLabel(status.version)
          : status.state === "failed"
            ? `${runtime} failed to start`
            : status.state === "exited"
              ? `${runtime} stopped`
              : status.state === "starting"
                ? `${runtime} starting…`
                : `${runtime} stopped`}
      </span>
    </footer>
  );
}
