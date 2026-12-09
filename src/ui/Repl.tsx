import { autocompletion, completionKeymap, moveCompletionSelection } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { Compartment, EditorSelection, EditorState, Prec } from "@codemirror/state";
import { drawSelection, EditorView, keymap } from "@codemirror/view";
import { getCM, Vim, vim } from "@replit/codemirror-vim";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as actions from "../actions";
import { lispCompletions, updateArglist } from "../editor/commands";
import { docTips } from "../editor/hover";
import { lispIndentation } from "../editor/indent";
import { dimParenTrails } from "../editor/parenTrail";
import { showLambda } from "../editor/lambda";
import { semanticHeads } from "../editor/semantic";
import { lisp } from "../editor/lisp";
import { editorSyntax } from "../editor/syntax";
import { lispPackage, lispRegionStart } from "../editor/region";
import { configureVim } from "../editor/setup";
import { structureExtension } from "../editor/structure";
import { optionKeys, structuralKeymap } from "../editor/structural";
import { useSettings } from "../settings";
import { projectLanguage, type State, type TranscriptItem, set, useStore, withItem } from "../store";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";
import { Icon } from "./Icon";
import { replMenu } from "./replMenu";
import { layout, promptText, putInRepl, recallInput, replBuffer, runInput, runOrCopy, searchHistory, setInput, shownRepl, TranscriptRenderer } from "./replBuffer";
import { displayKey, modKey, platform } from "../os";

const HISTORY = "zparen.replHistory";

/** Inputs run in any REPL, oldest first, shared by every REPL and kept across launches. */
const past: string[] = (() => {
  try {
    return JSON.parse(localStorage.getItem(HISTORY) ?? "[]");
  } catch {
    return [];
  }
})();

function remember(code: string) {
  if (past[past.length - 1] !== code) past.push(code);
  try {
    localStorage.setItem(HISTORY, JSON.stringify(past.slice(-500)));
  } catch {
    // History is a convenience.
  }
}

/** Where a REPL buffer's transcript comes from and where its input goes. */
type Source = {
  key: string;
  read: (s: State) => { transcript: TranscriptItem[]; package: string; reading: boolean };
  submit: (code: string, shown: string) => void;
  inspect: (presentation: number) => void;
};

const mainSource: Source = {
  key: "main",
  read: (s) => ({ transcript: s.transcript, package: s.package, reading: s.inputRequest !== null }),
  submit: (code, shown) => {
    if (useStore.getState().inputRequest) return void actions.answerInput(code);
    remember(shown);
    void actions.replEval(code, shown);
  },
  inspect: (id) => actions.inspectPresentation(id),
};

function extraSource(replId: number): Source {
  const repl = (s: State) => s.repls.find((r) => r.id === replId);
  return {
    key: `repl-${replId}`,
    read: (s) => {
      const r = repl(s);
      return { transcript: r?.transcript ?? [], package: r?.package ?? "COMMON-LISP-USER", reading: r?.reading ?? false };
    },
    submit: (code, shown) => {
      if (!repl(useStore.getState())?.reading) remember(shown);
      actions.replSend(replId, code, shown);
    },
    inspect: () => {},
  };
}

/** Vim's state in a REPL buffer, when the Vim setting is on. */
function vimState(view: EditorView): { insertMode?: boolean; visualMode?: boolean } | null {
  return (getCM(view)?.state as { vim?: { insertMode?: boolean; visualMode?: boolean } } | undefined)?.vim ?? null;
}

/** With Vim on, goes to insert mode at the end of the input, as a shell's vi mode does at each new prompt. */
function typeAtEnd(view: EditorView) {
  const cm = getCM(view);
  if (cm) {
    const state = vimState(view);
    if (state?.visualMode) Vim.handleKey(cm, "<Esc>", "mapping");
    if (!state?.insertMode) Vim.handleKey(cm, "i", "mapping");
  }
  view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
}

/**
 * After a Vim command, such as dd, that edits the input, puts back at the
 * prompt a cursor that Vim moved into the transcript. Vim does not know that
 * the prompt line stays when the input is deleted.
 */
function keepAtPrompt(view: EditorView) {
  const before = view.state;
  if (before.selection.main.head < before.field(layout).promptFrom) return;
  // Vim handles the key after this handler, in the same event.
  queueMicrotask(() => {
    const s = view.state;
    const { promptFrom } = s.field(layout);
    if (s.doc === before.doc || s.selection.main.head >= promptFrom) return;
    view.dispatch({ selection: { anchor: Math.max(promptFrom, s.doc.length - 1) }, scrollIntoView: true });
  });
}

/**
 * The REPL's keys that Vim would otherwise take. ⌃C, ⌃R and ⌃L keep their
 * REPL meaning in every mode. In normal mode, Enter runs the input and Up and
 * Down at its edge lines recall history, as they do while typing. Ahead of Vim,
 * which comes ahead of every keymap so that Escape leaves insert mode.
 */
/**
 * Ctrl+C interrupts Lisp. On Linux, where Ctrl+C also copies, it copies
 * instead while text is selected, as a terminal does.
 */
function interruptUnlessCopy(view: EditorView): boolean {
  if (!platform.mac && !view.state.selection.main.empty) return false;
  actions.interrupt();
  return true;
}

function vimReplKeys(source: Source, search: () => void) {
  return Prec.highest(
    EditorView.domEventHandlers({
      keydown(e, view) {
        const state = vimState(view);
        if (!state) return false;
        let done = false;
        if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
          if (e.code === "KeyC") done = interruptUnlessCopy(view);
          else if (e.code === "KeyR") done = (search(), true);
          else if (e.code === "KeyL") done = (clearTranscript(source), true);
        } else if (!state.insertMode && !state.visualMode && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
          if (e.key === "Enter") done = runOrCopy(view) && (typeAtEnd(view), true);
          else if (e.key === "ArrowUp") done = recallInput(view, -1, true);
          else if (e.key === "ArrowDown") done = recallInput(view, 1, true);
        }
        if (done) e.preventDefault();
        else if (!state.insertMode) keepAtPrompt(view);
        return done;
      },
    }),
  );
}

/** Input typed but not yet run, per REPL, kept while its buffer is hidden. */
const drafts = new Map<string, string>();

/** The buffer on show, for history search to fill. */
const shown = shownRepl;

function ReplBuffer({ source, onSearch }: { source: Source; onSearch: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const searchRef = useRef(onSearch);
  searchRef.current = onSearch;
  const viewRef = useRef<EditorView | null>(null);
  // The buffer reads and prompts in the project's language, so a new one is made when that changes.
  const language = useStore((s) => projectLanguage(s));
  const [menu, setMenu] = useState<{ x: number; y: number; items: (ContextMenuItem | null)[] } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  /**
   * A right-click offers what can be done with the selection, or with the
   * input, result or symbol under the pointer. Outside the selection it moves
   * the cursor there first, so the menu is about what was clicked.
   */
  const openMenu = (e: React.MouseEvent) => {
    const v = viewRef.current;
    if (!v || !(e.target instanceof Element) || !e.target.closest(".cm-content")) return;
    e.preventDefault();
    const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
    const sel = v.state.selection.main;
    if (pos !== null && (sel.empty || pos < sel.from || pos > sel.to)) v.dispatch({ selection: EditorSelection.cursor(pos) });
    const items = replMenu(v, {
      package: source.read(useStore.getState()).package,
      run: (code) => source.submit(code, code),
      inspect: (id) => source.inspect(id),
      clear: () => clearTranscript(source),
      say: (text) => say(source, text),
    }).map((item) =>
      item
        ? {
            id: item.id,
            label: item.label,
            run: () => {
              // REPL commands keep focus in the REPL; the assistant's take it to the chat.
              if (item.id !== "ask" && item.id !== "explain") v.focus();
              item.run(v);
            },
          }
        : null,
    );
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  useEffect(() => {
    if (!host.current) return;
    let cursor = past.length;
    let pending = "";
    const now = () => source.read(useStore.getState());
    configureVim();
    const vimKeys = new Compartment();
    const vimOn = () => (useSettings.getState().vim ? vim({ status: false }) : []);

    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: promptText(now().package),
        extensions: [
          vimReplKeys(source, () => searchRef.current()),
          // First among keymaps, as in the editor, so Escape leaves insert mode.
          vimKeys.of(vimOn()),
          replBuffer({
            reading: () => now().reading,
            submit: (code, text) => {
              cursor = past.length + 1;
              pending = "";
              source.submit(code, text);
            },
            history: (dir, current) => {
              if (cursor > past.length) cursor = past.length;
              if (cursor === past.length) pending = current;
              const next = Math.max(0, Math.min(past.length, cursor + dir));
              if (next === cursor) return null;
              cursor = next;
              return cursor === past.length ? pending : past[cursor];
            },
            inspect: (id) => source.inspect(id),
          }),
          // While Lisp reads raw text there is no Lisp region for parinfer to correct.
          lispRegionStart.of((s) => (now().reading ? s.doc.length : s.field(layout).inputStart)),
          lispPackage.of(() => now().package),
          editorSyntax.of(language.syntax),
          history(),
          lisp(),
          semanticHeads,
          dimParenTrails,
          showLambda,
          lispIndentation(() => useStore.getState().indentSpecs),
          EditorView.lineWrapping,
          // A drawn cursor, styled to be seen; the native caret is thin and pale.
          drawSelection(),
          bracketMatching(),
          structureExtension(),
          Prec.highest(keymap.of(structuralKeymap)),
          optionKeys,
          autocompletion({ override: [lispCompletions], activateOnTypingDelay: 120 }),
          // Vim's K shows a symbol's documentation here, as in the editor.
          docTips,
          Prec.high(
            keymap.of([
              { key: "Ctrl-n", run: moveCompletionSelection(true) },
              { key: "Ctrl-p", run: moveCompletionSelection(false) },
              { key: "Ctrl-c", run: interruptUnlessCopy },
              { key: "Ctrl-r", run: () => (searchRef.current(), true) },
              { key: "Mod-k", run: () => (clearTranscript(source), true) },
              { key: "Ctrl-l", run: () => (clearTranscript(source), true) },
            ]),
          ),
          keymap.of([...completionKeymap, ...historyKeymap, ...defaultKeymap]),
          EditorView.updateListener.of((u) => {
            if (u.selectionSet || u.docChanged) updateArglist(u.view);
          }),
          EditorView.theme({
            "&": { height: "100%" },
            ".cm-scroller": { fontFamily: "var(--mono)", fontSize: "var(--editor-font-size)", lineHeight: "1.5" },
          }),
        ],
      }),
    });

    const renderer = new TranscriptRenderer();
    const sync = () => {
      const s = now();
      renderer.setPrompt(view, s.package, s.reading);
      renderer.sync(view, s.transcript, s.package);
    };
    sync();
    const draft = drafts.get(source.key);
    if (draft) {
      const { inputStart } = view.state.field(layout);
      view.dispatch({ changes: { from: inputStart, to: view.state.doc.length, insert: draft } });
    }
    typeAtEnd(view);
    let before = now();
    const unsubscribe = useStore.subscribe(() => {
      const s = now();
      if (s.transcript !== before.transcript || s.package !== before.package || s.reading !== before.reading) sync();
      if (s.reading && !before.reading) {
        view.focus();
        typeAtEnd(view);
      }
      before = s;
    });
    const unwatchVim = useSettings.subscribe((s, prev) => {
      if (s.vim === prev.vim) return;
      view.dispatch({ effects: vimKeys.reconfigure(vimOn()) });
      typeAtEnd(view);
    });
    shown.view = view;
    viewRef.current = view;
    (window as unknown as { zenRepl?: EditorView }).zenRepl = view;
    if (shownRepl.pending) putInRepl(shownRepl.pending.code, shownRepl.pending.from, shownRepl.pending.to);

    return () => {
      drafts.set(source.key, view.state.doc.sliceString(view.state.field(layout).inputStart));
      unsubscribe();
      unwatchVim();
      if (shown.view === view) shown.view = null;
      viewRef.current = null;
      view.destroy();
    };
  }, [source, language]);

  return (
    <>
      <div className="repl-buffer" ref={host} data-testid="repl-input" onContextMenu={openMenu} />
      {menu && <ContextMenu {...menu} onClose={closeMenu} />}
    </>
  );
}

/** Adds a short notice, such as what Trace did, to SOURCE's transcript. */
function say(source: Source, text: string) {
  const item = { kind: "notice" as const, text, tone: "info" as const };
  if (source.key === "main") set((s) => ({ transcript: withItem(s.transcript, item) }));
  else set((s) => ({ repls: s.repls.map((r) => (`repl-${r.id}` === source.key ? { ...r, transcript: withItem(r.transcript, item) } : r)) }));
}

function clearTranscript(source: Source) {
  if (source.key === "main") set({ transcript: [] });
  else set((s) => ({ repls: s.repls.map((r) => (`repl-${r.id}` === source.key ? { ...r, transcript: [] } : r)) }));
}

/** ⌃R: finds an earlier input as the shell's reverse search does, and puts it in the input. */
function HistorySearch({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const matches = useMemo(() => searchHistory(past, query), [query]);
  const pick = (run: boolean) => {
    const code = matches[index];
    const view = shown.view;
    onClose();
    if (code === undefined || !view) return;
    setInput(view, code);
    view.focus();
    if (run) runInput(view);
    typeAtEnd(view);
  };
  const move = (by: number) => setIndex((i) => Math.max(0, Math.min(matches.length - 1, i + by)));

  return (
    <div className="history-search" data-testid="history-search">
      <div className="history-input">
        <span className="dim">Search history</span>
        <input
          autoFocus
          value={query}
          placeholder="Type part of an earlier input"
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onBlur={onClose}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onClose();
              shown.view?.focus();
            } else if (e.key === "Enter") {
              e.preventDefault();
              pick(modKey(e));
            } else if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "r")) {
              e.preventDefault();
              move(1);
            } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "s")) {
              e.preventDefault();
              move(-1);
            }
          }}
        />
        <span className="dim hint">{`↩ use · ${displayKey("Mod-Enter")} run · ${displayKey("Ctrl-r")} older`}</span>
      </div>
      {matches.length === 0 ? (
        <div className="history-empty dim">{past.length ? "No earlier input matches." : "Nothing run yet."}</div>
      ) : (
        <ul>
          {matches.map((m, i) => (
            <li
              key={m}
              className={i === index ? "selected" : ""}
              onMouseDown={(e) => {
                e.preventDefault();
                setIndex(i);
                pick(false);
              }}
            >
              <Highlighted text={m.split("\n")[0]} query={query} />
              {m.includes("\n") && <span className="dim"> …</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Highlighted({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return <code>{text}</code>;
  return (
    <code>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </code>
  );
}

export function Repl() {
  const repls = useStore((s) => s.repls);
  const active = useStore((s) => s.activeRepl);
  const [searching, setSearching] = useState(false);
  const extra = repls.find((r) => r.id === active);
  const source = useMemo(() => (extra ? extraSource(extra.id) : mainSource), [extra?.id]);

  return (
    <div className="repl">
      {repls.length > 0 && (
        <div className="repl-tabs" role="tablist">
          <button role="tab" className={`repl-tab ${extra ? "" : "active"}`} onClick={() => set({ activeRepl: null })}>
            Main
          </button>
          {repls.map((r) => (
            <span key={r.id} role="tab" className={`repl-tab ${r.id === active ? "active" : ""}`} onClick={() => set({ activeRepl: r.id })}>
              {r.name}
              {r.busy && <span className="dot starting" />}
              <button
                title={`Close ${r.name} and end its thread`}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.closeRepl(r.id);
                }}
              >
                <Icon name="x" size={9} />
              </button>
            </span>
          ))}
        </div>
      )}
      <ReplBuffer key={source.key} source={source} onSearch={() => setSearching(true)} />
      {searching && <HistorySearch onClose={() => setSearching(false)} />}
    </div>
  );
}
