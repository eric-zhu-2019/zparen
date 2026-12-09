import { useEffect, useState } from "react";
import * as actions from "../actions";
import type { DepNode } from "../protocol/DepNode";
import type { Dependency } from "../protocol/Dependency";
import { hasFeature, projectLanguage, useStore } from "../store";
import { DependencyPicker, PackagePicker } from "./Dependencies";
import { Icon } from "./Icon";

const SOURCE: Record<Dependency["source"], string> = {
  ocicl: "ocicl",
  quicklisp: "Quicklisp",
  local: "local",
  missing: "missing",
  raco: "raco pkg",
  akku: "Akku",
};

function state(d: Dependency) {
  if (d.source === "raco" || d.source === "akku") {
    if (!d.installed) return `Not installed. Install installs it${d.version ? `; ${wants(d)}` : ""}`;
    const has = d.installedVersion ? `Installed: ${d.installedVersion}` : "Installed";
    return d.version ? `${has}. ${wants(d)}` : has;
  }
  if (d.source === "missing") return "Nothing provides it yet; Load fetches it if the manager can";
  if (d.loaded) return "Loaded";
  return d.installed ? "Installed, not loaded" : "Not downloaded yet";
}

/** What the manifest asks for: a minimum version in info.rkt, a range in Akku.manifest. */
function wants(d: Dependency) {
  return d.source === "raco" ? `info.rkt asks for ${d.version} or later` : `Akku.manifest asks for ${d.version}`;
}

/** The Racket release a catalog URL is for, such as 8.13 in …/releases/8.13/catalog/. */
export function catalogRelease(url: string): string | null {
  return /\/releases\/([^/]+)\/catalog\/?$/.exec(url)?.[1] ?? null;
}

/** The version number in what a Lisp says of itself: "Racket v9.3", "Chez Scheme Version 10.3.0", or SBCL's "2.5.10". */
export function versionNumber(said: string): string {
  return /\d+(\.\d+)+/.exec(said)?.[0] ?? said;
}

const RUNTIME_NAMES: Record<string, string> = { Lisp: "SBCL", Chez: "Chez Scheme" };

/** The running Lisp and its version, such as "Racket 9.3". */
function RuntimeLine() {
  const session = useStore((s) => s.status.session);
  const runtime = useStore((s) => projectLanguage(s).runtime);
  if (session.state !== "ready") return null;
  return (
    <div className="pkg-runtime" data-testid="runtime-version">
      {RUNTIME_NAMES[runtime] ?? runtime} {versionNumber(session.version)}
    </div>
  );
}

/** Warns when raco pkg installs from a release catalog for another Racket, whose packages are compiled for it. */
function CatalogWarning() {
  const session = useStore((s) => s.status.session);
  const deps = useStore((s) => s.deps);
  const [catalogs, setCatalogs] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    actions.packageCatalogs().then((c) => live && setCatalogs(c), () => {});
    return () => {
      live = false;
    };
  }, [deps]);
  if (session.state !== "ready") return null;
  const running = versionNumber(session.version);
  const other = catalogs.map(catalogRelease).find((r) => r !== null && r !== running);
  if (!other) return null;
  const fix = `raco pkg config --set catalogs https://download.racket-lang.org/releases/${running}/catalog/ ""`;
  return (
    <div className="pkg-warning" role="alert" data-testid="catalog-warning" title={`raco pkg asks these catalogs, in order:\n${catalogs.join("\n")}`}>
      <strong>Packages come from the Racket {other} catalog.</strong> This is Racket {running}. A package from that catalog can be compiled for {other}, and then it cannot load. Racket's
      own settings name that catalog. To use the {running} catalog, run:
      <code>{fix}</code>
    </div>
  );
}

/** The versions ocicl offers for one dependency, fetched when opened. */
function VersionMenu({ dep, onClose }: { dep: Dependency; onClose: () => void }) {
  const [versions, setVersions] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    actions.dependencyVersions(dep.name).then(setVersions, (e) => setError(String(e?.message ?? e)));
  }, [dep.name]);
  return (
    <div className="pkg-versions" role="menu" aria-label={`Versions of ${dep.name}`}>
      {error ? (
        <div className="pkg-note">{error}</div>
      ) : versions === null ? (
        <div className="pkg-note">Asking ocicl…</div>
      ) : versions.length === 0 ? (
        <div className="pkg-note">ocicl lists no versions.</div>
      ) : (
        versions.map((v) => (
          <button
            key={v}
            role="menuitem"
            className={v === dep.version ? "current" : ""}
            onClick={() => {
              onClose();
              if (v !== dep.version) void actions.pinDependency(dep.name, v);
            }}
          >
            {v}
            {v === dep.version && <span className="pkg-note">pinned</span>}
          </button>
        ))
      )}
    </div>
  );
}

/** One package in the dependency tree, open to its own packages when `open` holds its path. */
function TreeNode({ node, path, open, toggle }: { node: DepNode; path: string; open: Set<string>; toggle: (path: string) => void }) {
  const shown = open.has(path);
  return (
    <li className="dep-node" data-testid={`tree-${node.name}`}>
      <div className="pkg-line">
        {node.children.length ? (
          <button className={`dep-toggle ${shown ? "open" : ""}`} aria-label={`${shown ? "Hide" : "Show"} what ${node.name} needs`} aria-expanded={shown} onClick={() => toggle(path)}>
            <Icon name="forward" size={10} />
          </button>
        ) : (
          <span className="dep-toggle" />
        )}
        <span className={`dot ${node.installed ? "ready" : "failed"}`} title={node.installed ? "Installed" : "Not installed"} />
        <span className="pkg-name">{node.name}</span>
        {node.repeated && <span className="pkg-note">shown above</span>}
      </div>
      {shown && (
        <ul>
          {node.children.map((c) => (
            <TreeNode key={c.name} node={c} path={`${path}/${c.name}`} open={open} toggle={toggle} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** The project's packages, each open to the packages it needs, and further on request. */
function DependencyTree({ racket }: { racket: boolean }) {
  const deps = useStore((s) => s.deps);
  const [roots, setRoots] = useState<DepNode[] | null | "offline">(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  useEffect(() => {
    let live = true;
    actions.dependencyTree().then(
      (r) => {
        if (!live) return;
        setRoots(r ?? "offline");
        setOpen(new Set((r ?? []).map((n) => n.name)));
      },
      () => live && setRoots("offline"),
    );
    return () => {
      live = false;
    };
  }, [deps]);
  const toggle = (path: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  if (roots === null) return <div className="packages-empty">Reading what each package needs…</div>;
  if (roots === "offline") return <div className="packages-empty">The Akku index cannot be reached, so the tree cannot show.</div>;
  return (
    <>
      <div className="pkg-note dep-tree-note">
        {racket ? "From each installed package's info.rkt. A package that is not installed shows nothing under it." : "From the Akku index, at each package's latest version."}
      </div>
      <ul className="packages-list dep-tree" data-testid="dependency-tree">
        {roots.map((n) => (
          <TreeNode key={n.name} node={n} path={n.name} open={open} toggle={toggle} />
        ))}
      </ul>
    </>
  );
}

/**
 * The packages a Racket project's info.rkt or a Chez project's Akku.manifest
 * lists. Add and Remove edit the file, and Install installs the missing.
 */
function ManifestPackages() {
  const project = useStore((s) => s.status.project);
  const deps = useStore((s) => s.deps);
  const [adding, setAdding] = useState(false);
  const [tree, setTree] = useState(false);
  const racket = !!project?.managers.some((m) => m.kind === "raco");
  const file = racket ? "info.rkt" : "Akku.manifest";
  return (
    <div className="packages" data-testid="packages">
      <div className="packages-bar">
        <button className="btn" onClick={() => setAdding(true)}>
          <Icon name="plus" size={11} /> Add
        </button>
        <button className="btn" disabled={!deps.some((d) => !d.installed)} onClick={() => void actions.installDeps()}>
          <Icon name="download" size={11} /> Install
        </button>
        <span className="grow" />
        <button
          className="icon-btn"
          title={tree ? "Show the list" : "Show the tree of what each package needs"}
          aria-pressed={tree}
          onClick={() => setTree((t) => !t)}
        >
          <Icon name="tree" size={12} />
        </button>
        <button className="icon-btn" title="Refresh" onClick={() => void actions.refreshSystems()}>
          <Icon name="refresh" size={12} />
        </button>
      </div>
      {adding && <PackagePicker racket={racket} onClose={() => setAdding(false)} />}
      <RuntimeLine />
      {racket && <CatalogWarning />}
      {deps.length === 0 ? (
        <div className="packages-empty">{file} lists no packages yet. Add one.</div>
      ) : tree ? (
        <DependencyTree racket={racket} />
      ) : (
        <ul className="packages-list">
          {deps.map((d) => (
            <li key={d.name} className="pkg" data-testid={`dep-${d.name}`}>
              <div className="pkg-line">
                <span className={`dot ${!d.installed || d.problem ? "failed" : "ready"}`} title={d.problem || state(d)} />
                <span className="pkg-name">{d.name}</span>
                <span className="pkg-version" title={state(d)}>
                  {(d.installed && d.installedVersion) || d.version || "—"}
                </span>
                <span className={`pkg-source ${d.installed ? d.source : "missing"}`}>{d.installed ? SOURCE[d.source] : "not installed"}</span>
                <span className="pkg-actions">
                  <button
                    className="icon-btn"
                    title={`Remove ${d.name}`}
                    onClick={() =>
                      actions.ask(`Remove ${d.name}?`, `It goes from ${file}. It stays installed, for other projects.`, [
                        { label: "Remove", kind: "danger", run: () => void actions.removePackage(d.name) },
                        { label: "Cancel", run: () => {} },
                      ])
                    }
                  >
                    <Icon name="x" size={11} />
                  </button>
                </span>
              </div>
              {d.problem && <div className="pkg-problem">{d.problem}</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The project's dependencies: where each comes from, in which version, and what to do with it. */
export function PackagesPanel() {
  const systems = useStore((s) => hasFeature("systems", s));
  return systems ? <SystemPackages /> : <ManifestPackages />;
}

function SystemPackages() {
  const project = useStore((s) => s.status.project);
  const systems = useStore((s) => s.systems);
  const deps = useStore((s) => s.deps);
  const [target, setTarget] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [versions, setVersions] = useState<string | null>(null);
  if (!project) return null;
  const pins = project.managers.some((m) => m.kind === "ocicl");
  // New dependencies go to the main system unless another is chosen; test systems are the rest.
  const main = systems.find((s) => s.name === project.name) ?? systems[0];
  const system = systems.find((s) => s.name === target) ?? main;
  const usedBy = (name: string) => systems.filter((s) => s.dependsOn.includes(name)).map((s) => s.name);

  return (
    <div className="packages" data-testid="packages">
      <div className="packages-bar">
        {systems.length > 1 && (
          <select className="select" aria-label="Add to system" value={system?.name} onChange={(e) => setTarget(e.target.value)}>
            {systems.map((s) => (
              <option key={s.name}>{s.name}</option>
            ))}
          </select>
        )}
        <button className="btn" disabled={!system} onClick={() => setAdding(true)}>
          <Icon name="plus" size={11} /> Add
        </button>
        <span className="grow" />
        <button
          className="icon-btn"
          title={actions.updatesOne() ? "Update every dependency to its latest release" : "Update the Quicklisp dists"}
          onClick={() => void actions.updateDeps()}
        >
          <Icon name="upgrade" size={12} />
        </button>
        <button className="icon-btn" title="Refresh" onClick={() => void actions.refreshSystems()}>
          <Icon name="refresh" size={12} />
        </button>
      </div>
      {adding && system && <DependencyPicker system={system} onClose={() => setAdding(false)} />}
      <RuntimeLine />
      {deps.length === 0 ? (
        <div className="packages-empty">No dependencies yet. Add one, and {pins ? "ocicl pins its version in ocicl.csv" : "Quicklisp fetches it as it loads"}.</div>
      ) : (
        <ul className="packages-list">
          {deps.map((d) => {
            const users = usedBy(d.name);
            return (
              <li key={d.name} className="pkg" data-testid={`dep-${d.name}`}>
                <div className="pkg-line">
                  <span className={`dot ${d.loaded ? "ready" : d.source === "missing" ? "failed" : ""}`} title={state(d)} />
                  <span className="pkg-name">{d.name}</span>
                  <span className="pkg-version" title={state(d)}>
                    {d.version || "—"}
                  </span>
                  <span className={`pkg-source ${d.source}`}>{SOURCE[d.source]}</span>
                  <span className="pkg-actions">
                    {(d.source === "ocicl" || actions.updatesOne()) && (
                      <button className="icon-btn" title={`Update ${d.name} to its latest release`} onClick={() => void actions.updateDependency(d.name)}>
                        <Icon name="upgrade" size={11} />
                      </button>
                    )}
                    {pins && (
                      <button className="icon-btn" title={`Choose the version of ${d.name}`} onClick={() => setVersions(versions === d.name ? null : d.name)}>
                        <Icon name="forward" size={11} />
                      </button>
                    )}
                    <button
                      className="icon-btn"
                      title={`Remove ${d.name}`}
                      onClick={() =>
                        actions.ask(`Remove ${d.name}?`, `It goes from ${users.join(", ")}${pins ? ", and from ocicl.csv" : ""}.`, [
                          { label: "Remove", kind: "danger", run: () => void actions.dropDependency(d.name) },
                          { label: "Cancel", run: () => {} },
                        ])
                      }
                    >
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                </div>
                {users.length > 0 && !(users.length === 1 && users[0] === main?.name) && <div className="pkg-users">used by {users.join(", ")}</div>}
                {versions === d.name && <VersionMenu dep={d} onClose={() => setVersions(null)} />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
