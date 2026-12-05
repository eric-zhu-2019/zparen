// The right panel's own window. The page opens it, copies its styles and theme
// into it, and renders the panel there through a portal, so the panel keeps the
// page's state. In the app, the window sticks to the main window's right edge
// until it is dragged away; see src-tauri/src/panel_window.rs.

import { useEffect, useState } from "react";
import { inTauri } from "../backend";
import { handleWindowKey } from "../keys";
import { useSettings } from "../settings";
import { set, useStore } from "../store";

/** How the app's panel windows' labels start. Each window gets a new one, so one closing never stands in for the next. */
const LABEL = "panel";
let opened = 0;
/** Attributes of the page's root that stay with the main window: its transparency, and the splash's colors. */
const LOCAL = new Set(["data-vibrancy", "data-splash"]);

function copyAttributes(from: Element, to: Element) {
  for (const a of [...to.attributes]) if (!from.hasAttribute(a.name) && !LOCAL.has(a.name)) to.removeAttribute(a.name);
  for (const a of [...from.attributes]) if (!LOCAL.has(a.name) && to.getAttribute(a.name) !== a.value) to.setAttribute(a.name, a.value);
}

function copyStyles(to: Document) {
  to.head.querySelectorAll("[data-copied]").forEach((n) => n.remove());
  for (const n of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
    const copy = to.importNode(n, true) as Element;
    copy.setAttribute("data-copied", "");
    to.head.appendChild(copy);
  }
}

// The app says when the main window fills the screen, and the panel's window has no room beside it.
if (inTauri) void import("@tauri-apps/api/event").then(({ listen }) => listen<boolean>("panel-room", (e) => set({ panelRoom: e.payload })));

/** Whether the right panel shows in its own window: when that is chosen, and the window has room. */
export function usePanelInWindow() {
  const chosen = useSettings((s) => s.rightWindow);
  const room = useStore((s) => s.panelRoom);
  return chosen && room;
}

let windowTheme: "light" | "dark" | null = null;

async function themeWindow(label: string) {
  if (!inTauri) return;
  const { getAllWindows } = await import("@tauri-apps/api/window");
  for (const w of await getAllWindows()) if (w.label === label || (label === LABEL && w.label.startsWith(`${LABEL}-`))) await w.setTheme(windowTheme);
}

/** Sets the appearance macOS draws the windows' own parts in: the main window's sidebar and the panel window's title bar. Null follows the system. */
export function setWindowTheme(theme: "light" | "dark" | null) {
  windowTheme = theme;
  void themeWindow("main").catch(() => null);
  void themeWindow(LABEL).catch(() => null);
}

/** The app's newest panel window, the one `window.open` just made. */
async function newestPanel() {
  if (!inTauri) return null;
  const { getAllWindows } = await import("@tauri-apps/api/window");
  const n = (label: string) => Number(label.slice(LABEL.length + 1));
  const panels = (await getAllWindows()).filter((w) => w.label.startsWith(`${LABEL}-`));
  return panels.sort((a, b) => n(b.label) - n(a.label))[0] ?? null;
}

/**
 * The element in the panel's own window to render the panel into, while
 * TITLE is shown there, and null otherwise. The window opens WIDTH points
 * wide. Closing it closes the panel. `failed` says the window could not
 * open, and the panel stays in the main window.
 */
export function usePanelWindow(title: string | null, width: number): { host: HTMLElement | null; failed: boolean } {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [failed, setFailed] = useState(false);
  const open = title !== null;
  useEffect(() => {
    if (!open) return;
    const w = window.open("about:blank", `zparen-panel-${++opened}`, `width=${Math.round(width)},height=600`);
    if (!w) {
      setFailed(true);
      return;
    }
    const doc = w.document;
    doc.open();
    doc.write('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
    doc.close();
    // The page's styles name their files relative to the page.
    const base = doc.createElement("base");
    base.href = location.href;
    doc.head.appendChild(base);
    copyStyles(doc);
    const mirror = () => {
      copyAttributes(document.documentElement, doc.documentElement);
      copyAttributes(document.body, doc.body);
    };
    mirror();
    // Styles change as the app runs: themes, fonts, and new styles in development.
    const styles = new MutationObserver(() => copyStyles(doc));
    styles.observe(document.head, { childList: true, subtree: true, characterData: true });
    const roots = new MutationObserver(mirror);
    roots.observe(document.documentElement, { attributes: true });
    roots.observe(document.body, { attributes: true });
    const root = doc.createElement("div");
    root.id = "root";
    doc.body.appendChild(root);
    // The app's shortcuts work in the panel's window too.
    w.addEventListener("keydown", handleWindowKey, true);
    let closing = false;
    w.addEventListener("pagehide", () => closing || set({ right: null }));
    setHost(root);
    setFailed(false);
    void themeWindow(LABEL).catch(() => null);
    // The app does not close a window for window.close(), so it is closed by its label.
    const native = newestPanel().catch(() => null);
    return () => {
      closing = true;
      styles.disconnect();
      roots.disconnect();
      setHost(null);
      w.close();
      void native.then((n) => n?.destroy()).catch(() => null);
    };
    // The width is where the window opens; changing it later does not open it again.
  }, [open]);
  useEffect(() => {
    if (host && title) host.ownerDocument.title = title;
  }, [host, title]);
  return { host, failed };
}
