import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import * as actions from "../actions";
import type { AvailableSystem } from "../protocol/AvailableSystem";
import type { CatalogPackage } from "../protocol/CatalogPackage";
import type { SystemInfo } from "../protocol/SystemInfo";
import { useReturnFocus } from "./focus";

const where = (s: AvailableSystem) => (s.source === "local" ? "on this Mac" : s.installed ? "Quicklisp, installed" : "Quicklisp");

/** Finds a system to depend on, in Quicklisp's dists and among systems ASDF knows. */
export function DependencyPicker({ system, onClose }: { system: SystemInfo; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<AvailableSystem[] | null>(null);
  const [index, setIndex] = useState(0);
  useReturnFocus(true);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return setItems(null);
    const t = setTimeout(async () => {
      const r = await actions.lisp({ op: "findSystems", query: q }).catch(() => null);
      setItems(r?.kind === "systems" ? r.items.filter((s) => s.name !== system.name) : []);
      setIndex(0);
    }, 200);
    return () => clearTimeout(t);
  }, [query, system.name]);

  const choose = (name: string) => {
    onClose();
    void actions.addDependency(system, name);
  };
  // A name typed exactly can be added even when no dist lists it, for vendored systems.
  const typed = query.trim().toLowerCase();
  const options = items ?? [];

  // In the page's body: the sidebar would hold a fixed overlay inside its own box.
  return createPortal(
    <div className="overlay" onMouseDown={onClose}>
      <div className="palette dependency-picker" role="dialog" aria-label={`Add a dependency to ${system.name}`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-title">Add a dependency to {system.name}</div>
        <input
          autoFocus
          placeholder="Search Quicklisp and this Mac…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") (e.preventDefault(), setIndex((i) => Math.min(options.length - 1, i + 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setIndex((i) => Math.max(0, i - 1)));
            else if (e.key === "Enter") {
              e.preventDefault();
              const pick = options[index]?.name ?? typed;
              if (pick) choose(pick);
            }
          }}
        />
        <div className="items" data-testid="dependency-results">
          {items === null && <div className="item sub">Type part of a system's name, such as alexandria or cl-ppcre.</div>}
          {items?.length === 0 && <div className="item sub">No system matches. ↩ adds “{typed}” as written.</div>}
          {options.map((s, i) => (
            <div key={s.name} className={`item ${i === index ? "selected" : ""}`} onMouseEnter={() => setIndex(i)} onMouseDown={() => choose(s.name)}>
              <span className="label" title={s.name}>
                {s.name}
              </span>
              <span className="sub" title={where(s)}>
                {where(s)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Finds a package in the Racket catalog or the Akku index, and the list in the manifest it goes to. */
export function PackagePicker({ racket, onClose }: { racket: boolean; onClose: () => void }) {
  const lists = racket ? (["deps", "build-deps"] as const) : (["depends", "depends/dev"] as const);
  const [list, setList] = useState<(typeof lists)[number]>(lists[0]);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<CatalogPackage[] | null | "offline">(null);
  const [index, setIndex] = useState(0);
  useReturnFocus(true);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return setItems(null);
    const t = setTimeout(async () => {
      const found = await actions.findPackages(q).catch(() => null);
      setItems(found ?? "offline");
      setIndex(0);
    }, 200);
    return () => clearTimeout(t);
  }, [query]);

  const options = Array.isArray(items) ? items : [];
  const choose = (pkg: CatalogPackage) => {
    onClose();
    void actions.addPackage(pkg, list);
  };
  const file = racket ? "info.rkt" : "Akku.manifest";

  return createPortal(
    <div className="overlay" onMouseDown={onClose}>
      <div className="palette dependency-picker" role="dialog" aria-label={`Add a package to ${file}`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-title">
          Add a package to {file}
          <select className="select" aria-label="List" value={list} onChange={(e) => setList(e.target.value as typeof list)}>
            {lists.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </div>
        <input
          autoFocus
          placeholder={racket ? "Search the Racket package catalog…" : "Search the Akku index…"}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") (e.preventDefault(), setIndex((i) => Math.min(options.length - 1, i + 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setIndex((i) => Math.max(0, i - 1)));
            else if (e.key === "Enter") {
              e.preventDefault();
              if (options[index]) choose(options[index]);
            }
          }}
        />
        <div className="items" data-testid="package-results">
          {items === null && <div className="item sub">Type part of a package's name or description, such as {racket ? "json" : "srfi"}.</div>}
          {items === "offline" && <div className="item sub">The {racket ? "Racket package catalog" : "Akku index"} cannot be reached. Edit {file} by hand.</div>}
          {Array.isArray(items) && items.length === 0 && <div className="item sub">No package matches.</div>}
          {options.map((p, i) => (
            <div key={p.name} className={`item ${i === index ? "selected" : ""}`} onMouseEnter={() => setIndex(i)} onMouseDown={() => choose(p)}>
              <span className="label" title={p.name}>
                {p.name}
              </span>
              <span className="sub" title={p.description}>
                {p.version ? `${p.version} · ` : ""}
                {p.description}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
