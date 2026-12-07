import "./renamed";
import React from "react";
import { fetchManifest, usePlugins } from "./plugins";
import ReactDOM from "react-dom/client";
import App from "./App";
import { backend, inTauri } from "./backend";
import { followFilePackage } from "./followPackage";
import { ask, autoImageFinished, autoSaveImageSoon, checkSoon, closeProject, filesChangedForImage, loadSystem, refreshImage, compileOutsideChanges, requestOpenProject, copyDiagnostics, refreshDependencies, refreshPackages, refreshGit, resyncBreakpoints, showFrame, syncWithDisk, trackLoadedFiles } from "./actions";
import { appendTranscript, dispatchEvent, get, hasFeature, set } from "./store";
import { markTour, openTour } from "./tour";
import { initParinfer } from "./editor/parinfer";
import "./styles.css";
import { clearRecentProjects, loadedSystems, rememberLoaded, syncRecentMenu } from "./platform";
import { toggleSidebar, useSettings } from "./settings";
import { guardWindowClose } from "./ui/Dialog";
import { platform } from "./os";

// The window is transparent with macOS's sidebar material behind it; the page lets it show through.
if (inTauri && platform.mac) document.documentElement.dataset.vibrancy = "";
// The title bar leaves room for macOS's window buttons; elsewhere the system draws its own frame.
if (platform.mac) document.documentElement.dataset.mac = "";
await initParinfer();
guardWindowClose();
followFilePackage();
/** The session state last reported, so a reload happens once per Lisp that becomes ready. */
let lastState: string | null = null;
let imageTimer: ReturnType<typeof setTimeout> | undefined;
backend.onEvent((e) => {
  dispatchEvent(e);
  if (e.type === "filesChanged") {
    filesChangedForImage();
    clearTimeout(imageTimer);
    imageTimer = setTimeout(() => void refreshImage(), 1000);
    syncWithDisk(e.paths);
    void compileOutsideChanges(e.paths);
    void refreshGit();
  }
  // Loading a system compiles its files afresh.
  if (e.type === "taskFinished" || (e.type === "status" && e.session.state === "ready")) resyncBreakpoints();
  const root = get().status.project?.root;
  if (root && e.type === "taskFinished" && e.ok && e.task.startsWith("load ")) {
    rememberLoaded(root, e.task.slice(5));
    // A system's load can add packages: the title bar lists them, and the REPL can follow a file into one.
    void refreshPackages();
    if (useSettings.getState().autoImage) autoSaveImageSoon();
  }
  // A Racket or Akku install runs as a program, so its packages read as installed once it ends.
  if (e.type === "taskFinished" && e.task === "install dependencies" && !hasFeature("systems")) void refreshDependencies();
  if (e.type === "taskFinished" && e.task === "save startup image") {
    autoImageFinished(e.ok);
    void refreshImage();
  }
  // A fresh Lisp has nothing of the project; load again what the last session loaded.
  const becameReady = e.type === "status" && e.session.state === "ready" && lastState !== "ready";
  if (e.type === "status") lastState = e.session.state;
  if (becameReady) {
    void fetchManifest();
    void refreshImage();
  }
  else if (e.type === "status" && e.session.state !== "ready") usePlugins.setState({ manifest: null });
  if (root && becameReady && useSettings.getState().reloadSystems) {
    const systems = loadedSystems(root).filter((name) => get().systems.some((s) => s.name === name) || get().systems.length === 0);
    if (systems.length) {
      appendTranscript({ kind: "notice", tone: "info", text: `Loading ${systems.join(", ")}, as in the last session. Settings ▸ General turns this off.` });
      for (const name of systems) void loadSystem(name);
    }
  }
  // Lisp now has these systems' files as they are on disk.
  if ((e.type === "taskFinished" && e.ok) || (e.type === "status" && e.session.state === "ready")) void trackLoadedFiles();
  // Files opened before Lisp was ready have not been checked yet, and a load
  // defines what open files use, which changes what their checks report.
  // Closing the debugger lets a stopped load go on, which also changes what they report.
  if (e.type === "taskFinished" || (e.type === "status" && e.session.state === "ready") || (e.type === "lisp" && e.event.kind === "debugReturn"))
    for (const t of get().tabs) checkSoon(t.path, 0);
  if (e.type === "lisp" && e.event.kind === "debug" && e.event.stepping) showFrame(e.event, 0, { remember: false });
  if (e.type === "lisp" && e.event.kind === "debug" && !e.event.stepping) markTour("debug");
  // The debugger shows in the REPL tab, so a stop shows that tab, as when tests run in the Tests tab.
  if (e.type === "lisp" && e.event.kind === "debug" && get().bottom !== "repl") set({ bottom: "repl" });
});

// Commits and checkouts happen outside ZParen, and .git is not watched.
window.addEventListener("focus", () => void refreshGit());

const MENU: Record<string, () => void> = {
  "new-project": () => set({ palette: null, newProject: true }),
  "open-project": () => void requestOpenProject(),
  "close-project": () => void closeProject(),
  "recent-clear": clearRecentProjects,
  "help-shortcuts": () => set({ palette: null, help: true }),
  "help-docs": () => set({ right: get().right === "docs" ? null : "docs" }),
  "help-tour": openTour,
  "help-learn": () => set({ right: get().right === "learn" ? null : "learn" }),
  "help-report": () => void copyDiagnostics(),
  settings: () => set({ palette: null, settingsOpen: true }),
  "toggle-sidebar": toggleSidebar,
};

type UpdateNews = { kind: "available" | "current" | "unconfigured" | "package" | "error"; version: string; notes: string };

function announceUpdate(n: UpdateNews) {
  const ok = [{ label: "OK", kind: "primary" as const, run: () => {} }];
  if (n.kind === "available") {
    ask(`ZParen ${n.version} is available`, n.notes || "Install it now? ZParen restarts into the new version; save your work first.", [
      {
        label: "Install and Restart",
        kind: "primary",
        run: async () => {
          const { invoke } = await import("@tauri-apps/api/core");
          await invoke("install_update").catch((e) => ask("The update did not install", String(e), ok));
        },
      },
      { label: "Later", run: () => {} },
    ]);
  } else if (n.kind === "current") ask("ZParen is up to date", `${n.version} is the latest release.`, ok);
  else if (n.kind === "package")
    ask("Update with a new package", `This copy of ZParen ${n.version} was installed from a .deb or .rpm, which does not update itself. Install the latest package from ${n.notes || "the releases page"}.`, ok);
  else if (n.kind === "unconfigured") ask("Updates are off in this build", "It was built without an update source, so it cannot look for new releases.", ok);
  else ask("Could not check for updates", n.notes, ok);
}

if (inTauri) {
  const { listen } = await import("@tauri-apps/api/event");
  await listen<string>("menu", (e) => (e.payload.startsWith("recent:") ? void requestOpenProject(e.payload.slice(7)) : MENU[e.payload]?.()));
  void syncRecentMenu();
  // The View menu says Hide Sidebar or Show Sidebar, for what it does now.
  const { invoke } = await import("@tauri-apps/api/core");
  const nameSidebarItem = (hidden: boolean) => void invoke("set_sidebar_hidden", { hidden }).catch(() => null);
  nameSidebarItem(useSettings.getState().sidebarHidden);
  useSettings.subscribe((s, before) => s.sidebarHidden !== before.sidebarHidden && nameSidebarItem(s.sidebarHidden));
  await listen<UpdateNews>("update", (e) => announceUpdate(e.payload));
}

// Every one-line field holds a name, a path, a symbol or code, which macOS must
// not capitalize, correct or spell-check as it does prose.
document.addEventListener("focusin", (e) => {
  if (!(e.target instanceof HTMLInputElement)) return;
  for (const [attr, value] of [["autocapitalize", "off"], ["autocorrect", "off"], ["autocomplete", "off"], ["spellcheck", "false"]]) {
    if (!e.target.hasAttribute(attr)) e.target.setAttribute(attr, value);
  }
}, true);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
