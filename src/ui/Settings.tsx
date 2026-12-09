import { useEffect, useMemo, useRef, useState } from "react";
import * as actions from "../actions";
import { CODE_FONTS, installed, UI_FONTS } from "../fonts";
import type { AssistantConfig } from "../protocol/AssistantConfig";
import type { AssistantStatus } from "../protocol/AssistantStatus";
import type { ProviderStatus } from "../protocol/ProviderStatus";
import type { LispOptions } from "../protocol/LispOptions";
import type { McpInfo } from "../protocol/McpInfo";
import { type Settings as EditorSettings, updateSettings, useSettings } from "../settings";
import { hasFeature, set, useStore } from "../store";
import { pickFile, revealInFinder } from "../platform";
import { allThemes, readThemeFiles, type ThemeKind, useThemes } from "../themes";
import { type PluginSetting, reloadPlugins, setPluginSetting, usePlugins } from "../plugins";
import { useReturnFocus } from "./focus";
import { modelName } from "./modelName";
import { FAMILIES, FAMILY_NAMES, type Family, familyOf, type Method, METHOD_HINTS, METHOD_NAMES, methodOf, MODEL_KEY, providerOf } from "./providers";
import { connectLocal } from "./localModel";
import { displayKey } from "../os";

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="setting">
      <div className="setting-label">{label}</div>
      <div className="setting-control">
        {children}
        {hint && <div className="setting-hint">{hint}</div>}
      </div>
    </div>
  );
}

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

/** The select's value for a family typed in; no font has this name. */
const OTHER = "\0other";

/**
 * A font family: the default, one of the common families this Mac has, or
 * any other name typed in. The sample shows the choice in that font.
 */
function FontPicker({ value, onChange, candidates, defaultName, label, sample, code }: {
  value: string;
  onChange: (v: string) => void;
  candidates: string[];
  defaultName: string;
  label: string;
  sample: string;
  code: boolean;
}) {
  const available = useMemo(() => candidates.filter((f) => f !== defaultName && installed(f)), [candidates, defaultName]);
  const [other, setOther] = useState(value !== "" && !available.includes(value));
  const [typed, setTyped] = useState(value);
  const missing = value !== "" && !installed(value);
  return (
    <>
      <div className="path-input">
        <select
          className="select"
          aria-label={label}
          value={other ? OTHER : value}
          onChange={(e) => {
            const v = e.target.value;
            setOther(v === OTHER);
            if (v !== OTHER) onChange(v);
          }}
        >
          <option value="">{defaultName} (default)</option>
          {available.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
          <option value={OTHER}>Other…</option>
        </select>
        {other && (
          <input
            className="font-name"
            aria-label={`${label} name`}
            placeholder="Font family name"
            value={typed}
            autoFocus
            onChange={(e) => setTyped(e.target.value)}
            onBlur={() => onChange(typed.trim())}
            onKeyDown={(e) => e.key === "Enter" && onChange(typed.trim())}
          />
        )}
      </div>
      <div className={`font-sample ${code ? "code" : ""}`} data-testid={`${label.toLowerCase().replace(/ /g, "-")}-sample`}>
        {sample}
      </div>
      {missing && <div className="setting-hint">This Mac has no font named {value}, so {defaultName} is used.</div>}
    </>
  );
}

function ThemeRows() {
  const s = useSettings();
  const { dir, user, problems } = useThemes();
  const reload = () => actions.request({ type: "themes" }).then((r) => r.type === "themes" && readThemeFiles(r.dir, r.files));
  const picker = (kind: ThemeKind) => (
    <select
      className="select"
      aria-label={`${kind === "light" ? "Light" : "Dark"} theme`}
      value={kind === "light" ? s.lightTheme : s.darkTheme}
      onChange={(e) => updateSettings(kind === "light" ? { lightTheme: e.target.value } : { darkTheme: e.target.value })}
    >
      {allThemes(user)
        .filter((t) => t.kind === kind)
        .map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
    </select>
  );
  return (
    <>
      <Row label="Light theme">{picker("light")}</Row>
      <Row label="Dark theme">{picker("dark")}</Row>
      <Row label="Your themes" hint='A theme is a JSON file in the themes folder: { "name": "Paper", "kind": "light", "colors": { "bg": "#ffffff", "syn-string": "#a31515" } }. Colors left out keep ZParen’s.'>
        <div className="path-input">
          <button className="btn" disabled={!dir} onClick={() => revealInFinder(dir)}>
            Open Themes Folder
          </button>
          <button className="btn" onClick={() => void reload()}>
            Reload Themes
          </button>
        </div>
        {dir && (
          <div className="setting-hint" data-testid="themes-dir">
            {dir}
          </div>
        )}
        {problems.map((p) => (
          <div key={p} className="setting-hint theme-problem" data-testid="theme-problem">
            {p}
          </div>
        ))}
      </Row>
    </>
  );
}

function PluginSettingControl({ setting }: { setting: PluginSetting }) {
  const [typed, setTyped] = useState(String(setting.value ?? ""));
  const label = `${setting.plugin}: ${setting.title}`;
  if (setting.type === "boolean")
    return <Toggle label={setting.title} checked={setting.value === true} onChange={(v) => void setPluginSetting(setting.id, v)} />;
  if (setting.type === "choice")
    return (
      <select className="select" aria-label={label} value={String(setting.value ?? "")} onChange={(e) => void setPluginSetting(setting.id, e.target.value)}>
        {setting.choices.map((c) => (
          <option key={c} value={c}>
            {c}
          </option>
        ))}
      </select>
    );
  const commit = () => {
    if (setting.type === "number" && !Number.isFinite(Number(typed))) return setTyped(String(setting.value ?? ""));
    void setPluginSetting(setting.id, setting.type === "number" ? Number(typed) : typed);
  };
  return (
    <div className="path-input">
      <input
        aria-label={label}
        inputMode={setting.type === "number" ? "decimal" : undefined}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
      />
    </div>
  );
}

function Plugins() {
  const manifest = usePlugins((s) => s.manifest);
  if (!manifest)
    return (
      <Row label="Plugins">
        <div className="setting-hint">Plugins run in Lisp. They show here once a project's Lisp is running.</div>
      </Row>
    );
  return (
    <>
      <Row
        label="Plugins folder"
        hint="Each file.lisp in it, or folder with init.lisp or an ASDF system of its name, is a plugin. Every project's Lisp loads them. docs/plugins.md describes the API."
      >
        <div className="path-input">
          <button className="btn" disabled={!manifest.directory} onClick={() => manifest.directory && revealInFinder(manifest.directory)}>
            Open Plugins Folder
          </button>
          <button className="btn" onClick={() => void reloadPlugins()}>
            Reload Plugins
          </button>
        </div>
        {manifest.directory && (
          <div className="setting-hint" data-testid="plugins-dir">
            {manifest.directory}
          </div>
        )}
      </Row>
      <Row label="Loaded">
        {manifest.plugins.length === 0 && <div className="setting-hint">No plugins yet.</div>}
        {manifest.plugins.map((p) => (
          <div key={p.name} data-testid="plugin">
            <span>{p.name}</span>
            {p.error && <div className="setting-hint theme-problem">{p.error}</div>}
          </div>
        ))}
      </Row>
      {manifest.settings.map((setting) => (
        <Row key={setting.id} label={setting.title} hint={[setting.plugin, setting.doc].filter(Boolean).join(" · ")}>
          <PluginSettingControl setting={setting} />
        </Row>
      ))}
    </>
  );
}

function General() {
  const s = useSettings();
  const put = (patch: Partial<EditorSettings>) => updateSettings(patch);
  return (
    <>
      <Row label="Appearance">
        <div className="segmented">
          {(["system", "light", "dark"] as const).map((t) => (
            <button key={t} className={s.theme === t ? "active" : ""} onClick={() => put({ theme: t })}>
              {t === "system" ? "Match System" : t === "light" ? "Light" : "Dark"}
            </button>
          ))}
        </div>
      </Row>
      <ThemeRows />
      <Row label="Font size" hint={`${displayKey("Mod-+")} and ${displayKey("Mod--")} change it too.`}>
        <div className="stepper-input">
          <button aria-label="Smaller" onClick={() => put({ fontSize: Math.max(9, s.fontSize - 1) })}>
            −
          </button>
          <span>{s.fontSize} pt</span>
          <button aria-label="Larger" onClick={() => put({ fontSize: Math.min(28, s.fontSize + 1) })}>
            +
          </button>
        </div>
      </Row>
      <Row label="Panel font size" hint="The text of the Assistant and Learn Lisp panels.">
        <div className="stepper-input">
          <button aria-label="Decrease panel font size" onClick={() => put({ panelFontSize: Math.max(9, s.panelFontSize - 1) })}>
            −
          </button>
          <span>{s.panelFontSize} pt</span>
          <button aria-label="Increase panel font size" onClick={() => put({ panelFontSize: Math.min(28, s.panelFontSize + 1) })}>
            +
          </button>
        </div>
      </Row>
      <Row label="Lines" hint={`${displayKey("Alt-z")} switches it too.`}>
        <Toggle label="Wrap long lines" checked={s.wordWrap} onChange={(wordWrap) => put({ wordWrap })} />
      </Row>
      <Row
        label="Problems"
        hint={
          s.problems === "inline"
            ? "Each warning and error shows at the end of its line. Click it for the full message, Copy and Ask AI to fix."
            : "A box opens when the cursor reaches a warning or error."
        }
      >
        <select className="select" aria-label="Show problems" value={s.problems} onChange={(e) => put({ problems: e.target.value as "inline" | "box" })}>
          <option value="inline">At the end of the line</option>
          <option value="box">In a box at the cursor</option>
        </select>
      </Row>
      <Row label="Editor font" hint="Code in the editor, the REPL and the panels.">
        <FontPicker
          label="Editor font"
          value={s.editorFont}
          onChange={(editorFont) => put({ editorFont })}
          candidates={CODE_FONTS}
          defaultName="SF Mono"
          sample={'(defun greet (name) (format nil "Hello, ~a!" name)) ; 0O 1lI'}
          code
        />
      </Row>
      <Row label="Interface font" hint="Menus, panels, tabs and messages.">
        <FontPicker
          label="Interface font"
          value={s.uiFont}
          onChange={(uiFont) => put({ uiFont })}
          candidates={UI_FONTS}
          defaultName="System"
          sample="Compiled greet in 0.02s: 0 notes"
          code={false}
        />
      </Row>
      <Row label="Projects" hint="Each session starts a fresh Lisp. This loads the systems you loaded last time, so the project is ready as you left it.">
        <Toggle label="Load the systems loaded last time" checked={s.reloadSystems} onChange={(reloadSystems) => put({ reloadSystems })} />
      </Row>
      <Row label="REPL package" hint="Switching to a file switches the REPL to the file's in-package, when Lisp has that package. An in-package you type in the REPL holds until you switch files.">
        <Toggle label="Follow the file being edited" checked={s.replFollowsFile} onChange={(replFollowsFile) => put({ replFollowsFile })} />
      </Row>
      <Row label="Learn Lisp" hint="The course stays in Help ▸ Learn Lisp and the command palette.">
        <Toggle label="Show the Lisp course on the Welcome screen" checked={s.learnOnWelcome} onChange={(learnOnWelcome) => put({ learnOnWelcome })} />
      </Row>
      <Row label="Keys" hint="Vim works in the editor; Emacs sequences such as C-c C-c work in any mode.">
        <Toggle label="Vim keys" checked={s.vim} onChange={(vim) => put({ vim })} />
        <Toggle label="Emacs key sequences" checked={s.emacs} onChange={(emacs) => put({ emacs })} />
      </Row>
      <Row label="Parentheses" hint="Parinfer keeps them balanced from indentation as you type.">
        <Toggle label="Parinfer" checked={s.parinfer} onChange={(parinfer) => put({ parinfer })} />
        <Toggle label="Dim the closing parentheses parinfer moves" checked={s.dimParenTrails} onChange={(dimParenTrails) => put({ dimParenTrails })} />
        <Toggle label="Show indent guides under open parentheses" checked={s.indentGuides} onChange={(indentGuides) => put({ indentGuides })} />
      </Row>
      <Row label="Colors" hint="Asks the running Lisp what each form's head names, so your own macros look like when and with-open-file.">
        <Toggle label="Color macros and functions from the running Lisp" checked={s.semanticColors} onChange={(semanticColors) => put({ semanticColors })} />
      </Row>
      <Row label="Symbols" hint="The file keeps lambda. A lambda at the cursor shows as typed.">
        <Toggle label="Show lambda as λ" checked={s.showLambda} onChange={(showLambda) => put({ showLambda })} />
      </Row>
      <Row label="Checking" hint="Compiles the file in the background as you type, without loading it, and marks warnings and errors.">
        <Toggle label="Check code as you type" checked={s.liveCheck} onChange={(liveCheck) => put({ liveCheck })} />
      </Row>
      <Row label="Saving" hint="Compiles each top-level form that changed into the running Lisp, so go to definition and references follow your edits. Files of systems not loaded yet are only saved. Changes from git or another editor to a loaded file compile the same way.">
        <Toggle label="Compile changes when saving" checked={s.compileOnSave} onChange={(compileOnSave) => put({ compileOnSave })} />
        <Toggle label="Compile changes made outside ZParen" checked={s.compileOnChange} onChange={(compileOnChange) => put({ compileOnChange })} />
      </Row>
    </>
  );
}

type Program = "sbcl" | "chez" | "racket";

const PROGRAMS: { key: Program; label: string; install: string }[] = [
  { key: "sbcl", label: "SBCL", install: "brew install sbcl" },
  { key: "chez", label: "Chez Scheme", install: "brew install chezscheme" },
  { key: "racket", label: "Racket", install: "brew install minimal-racket" },
];

function Lisp() {
  const [saved, setSaved] = useState<LispOptions | null>(null);
  const [draft, setDraft] = useState<LispOptions | null>(null);
  const [found, setFound] = useState<Record<Program, string | null>>({ sbcl: null, chez: null, racket: null });
  const ready = useStore((s) => s.status.session.state !== "starting");
  const image = useStore((s) => hasFeature("image", s));

  const load = async () => {
    const r = await actions.request({ type: "lispOptions" });
    if (r.type !== "lispOptions") return;
    setSaved(r.options);
    setDraft((d) => d ?? r.options);
    setFound({ sbcl: r.sbcl, chez: r.chez, racket: r.racket });
  };
  useEffect(() => void load(), []);
  if (!draft || !saved) return <div className="setting-hint">Loading…</div>;

  const save = async (next: LispOptions) => {
    setDraft(next);
    await actions.request({ type: "setLispOptions", options: next });
    await load();
  };
  const changed = JSON.stringify(saved) !== JSON.stringify(draft);
  const programRow = ({ key, label, install }: (typeof PROGRAMS)[number]) => (
    <Row key={key} label={label} hint={found[key] ? `Using ${found[key]}.` : `No ${key} found. Install it with ${install}, or choose the program.`}>
      <div className="path-input">
        <input
          aria-label={`${label} program`}
          placeholder={key === "sbcl" ? "Find it on PATH and in Homebrew" : `Find ${key} on PATH and in Homebrew`}
          value={draft[key]}
          onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
          onBlur={() => changed && save(draft)}
        />
        <button
          className="btn"
          onClick={async () => {
            const path = await pickFile(`Choose the ${key} program`);
            if (path) await save({ ...draft, [key]: path });
          }}
        >
          Choose…
        </button>
      </div>
    </Row>
  );
  const startedWith = useStore.getState().status.session;

  return (
    <>
      {programRow(PROGRAMS[0])}
      <Row label="Heap" hint="SBCL's dynamic space. Leave it at 0 for SBCL's default.">
        <div className="path-input narrow">
          <input
            type="number"
            min={0}
            step={512}
            value={draft.heapMb}
            onChange={(e) => setDraft({ ...draft, heapMb: Math.max(0, Number(e.target.value) || 0) })}
            onBlur={() => changed && save(draft)}
          />
          <span className="setting-hint">MB</span>
        </div>
      </Row>
      <Row label="Startup" hint="An init file can break the connection ZParen needs, so it is off by default.">
        <Toggle label="Load ~/.sbclrc" checked={draft.loadUserinit} onChange={(loadUserinit) => save({ ...draft, loadUserinit })} />
      </Row>
      <Row label="Debugging" hint="Keeps locals and stepping for code you compile, at some cost in speed. Builds are not affected.">
        <Toggle label="Compile for debugging" checked={draft.debugCode} onChange={(debugCode) => save({ ...draft, debugCode })} />
      </Row>
      {PROGRAMS.slice(1).map(programRow)}
      {image && <StartupImage />}
      <div className="settings-apply">
        <span className="setting-hint">
          {startedWith.state === "ready" ? "Changes apply the next time Lisp starts." : "Lisp stopped."}
        </span>
        <button className="btn" disabled={!ready} onClick={actions.restartSession}>
          Restart Lisp
        </button>
      </div>
    </>
  );
}

function StartupImage() {
  const project = useStore((s) => s.status.project);
  const saving = useStore((s) => s.tasks["save startup image"]?.running ?? false);
  const image = useStore((s) => s.image);
  const auto = useSettings((s) => s.autoImage);
  useEffect(() => {
    if (project && !saving) void actions.refreshImage();
  }, [project, saving]);
  useStore((s) => s.systems);
  const systems = actions.imageSystems();
  const clean = () =>
    actions.ask("Delete all startup images?", "Every project's image and ZParen's cached base cores are deleted. The next start builds a fresh base core.", [
      { label: "Delete All", kind: "danger", run: () => void actions.cleanImages() },
      { label: "Cancel", run: () => {} },
    ]);
  return (
    <>
      {project && (
        <Row
          label="Startup image"
          hint={
            image
              ? `Saved ${new Date(image.saved * 1000).toLocaleString()}, ${image.megabytes} MB. ${image.stale ? `${image.stale} ${image.used ? "Lisp still starts from it, then compiles what changed." : "Lisp starts without it."}` : "Lisp starts from it with the project's systems already loaded."}`
              : `Saves ${systems.join(", ") || "the project"} loaded into an image, so Lisp starts with them. It is built in a separate SBCL; the running Lisp is not touched.`
          }
        >
          <div className="path-input">
            <button className="btn" disabled={saving || systems.length === 0} onClick={() => actions.saveImage(systems)}>
              {saving ? "Saving…" : image ? "Save again" : "Save startup image"}
            </button>
            {image && (
              <button className="btn danger" disabled={saving} onClick={() => actions.request({ type: "deleteImage" }).then(actions.refreshImage)}>
                Delete
              </button>
            )}
          </div>
        </Row>
      )}
      <Row label="Keep up to date" hint="After a load, a missing or old startup image is saved again in a separate SBCL. Loading the project there runs its load-time code a second time.">
        <Toggle label="Keep a startup image up to date" checked={auto} onChange={(autoImage) => updateSettings({ autoImage })} />
        <button className="btn danger" disabled={saving} onClick={clean}>
          Delete all startup images…
        </button>
      </Row>
    </>
  );
}

/** Where an API key comes from. */
const KEYS: Record<"claude" | "openai", { vendor: string; env: string; placeholder: string }> = {
  claude: { vendor: "Anthropic", env: "ANTHROPIC_API_KEY", placeholder: "sk-ant-…" },
  openai: { vendor: "OpenAI", env: "OPENAI_API_KEY", placeholder: "sk-…" },
};

/** One of a provider's models, or any other model name typed in. */
function ModelPicker({ label, value, models, onChange }: { label: string; value: string; models: string[]; onChange: (v: string) => void }) {
  const [other, setOther] = useState(!models.includes(value));
  const [typed, setTyped] = useState(value);
  const commit = () => typed.trim() && onChange(typed.trim());
  return (
    <div className="path-input">
      <select
        className="select"
        aria-label={label}
        value={other ? OTHER : value}
        onChange={(e) => {
          const v = e.target.value;
          setOther(v === OTHER);
          if (v !== OTHER) onChange(v);
        }}
      >
        {models.map((m) => (
          <option key={m} value={m} title={m}>
            {modelName(m)}
          </option>
        ))}
        <option value={OTHER}>Other…</option>
      </select>
      {other && (
        <input
          aria-label={`${label} name`}
          placeholder="Model name"
          value={typed}
          autoFocus
          onChange={(e) => setTyped(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && commit()}
        />
      )}
    </div>
  );
}

function KeyRow({ provider, status, onSaved }: { provider: "claude" | "openai"; status: ProviderStatus; onSaved: () => void }) {
  const [key, setKey] = useState("");
  const { vendor, env, placeholder } = KEYS[provider];
  const source = status.source;
  return (
    <Row
      label={`${vendor} API key`}
      hint={
        source === "environment"
          ? `Set by ${env} in the environment.`
          : source === "ant"
            ? "Taken from the ant command line tool's login."
            : status.configured
              ? "Saved in ZParen's data folder."
              : `Paste a key from your ${vendor} account.`
      }
    >
      <div className="path-input">
        <input type="password" aria-label={`${vendor} API key`} placeholder={status.configured ? "•••••••• saved" : placeholder} value={key} onChange={(e) => setKey(e.target.value)} />
        <button
          className="btn"
          disabled={!key.trim()}
          onClick={async () => {
            await actions.request({ type: "assistantSetKey", provider, key: key.trim() });
            setKey("");
            onSaved();
          }}
        >
          Save
        </button>
      </div>
    </Row>
  );
}

/** Whether Claude Code or Codex is ready, and what to do when it is not. */
function LoginRow({ provider, status, onCheck }: { provider: "claudeCode" | "codex"; status: ProviderStatus; onCheck: () => void }) {
  return (
    <Row label="Login" hint={status.note ?? `Ready. Uses the login of the ${provider === "codex" ? "codex" : "claude"} command on this Mac.`}>
      <button className="btn" onClick={onCheck}>
        Check Again
      </button>
    </Row>
  );
}

/** The local server's address, and whether it answers. */
function ServerRow({ status, onConnect }: { status: AssistantStatus; onConnect: (url: string) => Promise<unknown> }) {
  const [url, setUrl] = useState(status.config.localUrl);
  const [checking, setChecking] = useState(false);
  const n = status.local.models.length;
  const connect = async () => {
    setChecking(true);
    await onConnect(url);
    setChecking(false);
  };
  return (
    <Row
      label="Server"
      hint={
        checking
          ? "Connecting…"
          : (status.local.note ?? `Connected. The server lists ${n} model${n === 1 ? "" : "s"}. ${METHOD_HINTS.local}`)
      }
    >
      <div className="path-input">
        <input
          aria-label="Server address"
          placeholder="localhost:11434"
          spellCheck={false}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void connect()}
        />
        <button className="btn" disabled={checking} onClick={() => void connect()}>
          {url.trim() === status.config.localUrl && status.config.localUrl ? "Check Again" : "Connect"}
        </button>
      </div>
    </Row>
  );
}

/** A key for a local server that asks for one. Most do not. */
function LocalKeyRow({ status, onSaved }: { status: ProviderStatus; onSaved: () => void }) {
  const [key, setKey] = useState("");
  const saved = status.source !== null;
  return (
    <Row
      label="API key"
      hint={saved ? "Saved in ZParen's data folder. Save an empty key to remove it." : "Optional. Only for a server that asks for a key, such as vLLM started with --api-key."}
    >
      <div className="path-input">
        <input type="password" aria-label="Local server API key" placeholder={saved ? "•••••••• saved" : "None"} value={key} onChange={(e) => setKey(e.target.value)} />
        <button
          className="btn"
          disabled={!key.trim() && !saved}
          onClick={async () => {
            await actions.request({ type: "assistantSetKey", provider: "local", key: key.trim() });
            setKey("");
            onSaved();
          }}
        >
          {key.trim() || !saved ? "Save" : "Remove"}
        </button>
      </div>
    </Row>
  );
}

/** The command that lets Claude Code in a terminal work in this image. */
function McpRow() {
  const [mcp, setMcp] = useState<McpInfo | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    actions.request({ type: "mcpInfo" }).then((r) => r.type === "mcp" && setMcp(r.info));
  }, []);
  return (
    <Row
      label="Claude Code in a terminal"
      hint={mcp ? "Run this once in a terminal. Claude Code can then evaluate, compile and debug in this Lisp." : "The MCP server is not running."}
    >
      {mcp && (
        <div className="setting-command">
          <pre>{mcp.claudeCommand}</pre>
          <button className="btn" onClick={() => navigator.clipboard.writeText(mcp.claudeCommand).then(() => setCopied(true))}>
            {copied ? "Copied" : "Copy Command"}
          </button>
        </div>
      )}
    </Row>
  );
}

/**
 * Two choices, the assistant and how it signs in, then the model and the key
 * or login for that pair. A local model has a server address instead.
 */
function Assistant() {
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  // Only the reply to the newest request shows. An older one, late, would undo a choice made since.
  const latest = useRef(0);
  const apply = (request: Promise<(AssistantStatus & { type: string }) | { type: string } | null>) => {
    const n = ++latest.current;
    return request.then((r) => {
      if (n === latest.current && r?.type === "assistant") setStatus(r as AssistantStatus);
    });
  };
  const refresh = () => apply(actions.request({ type: "assistantStatus" }));
  useEffect(() => void refresh(), []);
  if (!status) return null;
  // The choice shows at once, so a second change made before the reply builds on it.
  const configure = (change: Partial<AssistantConfig>) => {
    const config = { ...status.config, ...change };
    setStatus({ ...status, config });
    return apply(actions.request({ type: "assistantConfigure", config }));
  };
  const provider = status.config.provider;
  const family = familyOf(provider);
  const method = methodOf(provider);
  return (
    <>
      <Row label="Assistant" hint="The chat's model menu switches too.">
        <select className="select" aria-label="Assistant" value={family} onChange={(e) => void configure({ provider: providerOf(e.target.value as Family, method) })}>
          {FAMILIES.map((f) => (
            <option key={f} value={f}>
              {FAMILY_NAMES[f]}
            </option>
          ))}
        </select>
      </Row>
      {provider === "local" ? (
        <ServerRow key={status.config.localUrl} status={status} onConnect={(url) => apply(connectLocal(status.config, url).then((r) => r && { ...r, type: "assistant" }))} />
      ) : (
        <Row label="Sign in with" hint={METHOD_HINTS[provider]}>
          <select className="select" aria-label="Sign in with" value={method} onChange={(e) => void configure({ provider: providerOf(family, e.target.value as Method) })}>
            {(["api", "login"] as const).map((m) => (
              <option key={m} value={m}>
                {METHOD_NAMES[m]}
              </option>
            ))}
          </select>
        </Row>
      )}
      <Row label="Model">
        <ModelPicker
          key={`${provider}:${status[provider].models.join()}`}
          label={family === "local" ? "Local model" : `${FAMILY_NAMES[family]} model`}
          value={status.config[MODEL_KEY[provider]]}
          models={status[provider].models}
          onChange={(model) => void configure({ [MODEL_KEY[provider]]: model })}
        />
      </Row>
      {provider === "local" ? (
        <LocalKeyRow status={status.local} onSaved={refresh} />
      ) : provider === "claude" || provider === "openai" ? (
        <KeyRow provider={provider} status={status[provider]} onSaved={refresh} />
      ) : (
        <LoginRow provider={provider} status={status[provider]} onCheck={refresh} />
      )}
      <McpRow />
    </>
  );
}

const SECTIONS = { general: "General", lisp: "Lisp", plugins: "Plugins", assistant: "Assistant" } as const;

export function SettingsScreen() {
  const open = useStore((s) => s.settingsOpen);
  const section = useStore((s) => s.settingsSection);
  const setSection = (settingsSection: keyof typeof SECTIONS) => set({ settingsSection });
  useReturnFocus(open);
  if (!open) return null;
  const close = () => set({ settingsOpen: false });
  return (
    <div className="overlay" onMouseDown={close} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="settings" role="dialog" aria-label="Settings" tabIndex={-1} onMouseDown={(e) => e.stopPropagation()} data-testid="settings">
        <nav className="settings-nav">
          {(Object.keys(SECTIONS) as (keyof typeof SECTIONS)[]).map((k) => (
            <button key={k} className={section === k ? "active" : ""} onClick={() => setSection(k)}>
              {SECTIONS[k]}
            </button>
          ))}
        </nav>
        <div className="settings-body">
          <div className="settings-head">
            <h2>{SECTIONS[section]}</h2>
            <button className="btn primary" onClick={close}>
              Done
            </button>
          </div>
          {section === "general" ? <General /> : section === "lisp" ? <Lisp /> : section === "plugins" ? <Plugins /> : <Assistant />}
        </div>
      </div>
    </div>
  );
}
