//! The package catalogs of Racket and Akku, read online: what Add offers, and
//! what each package depends on, for the dependency tree. Each catalog is
//! fetched the first time it is needed and kept in memory.

use crate::sexp::Sexp;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};
use ts_rs::TS;

const RACKET_CATALOG: &str = "https://pkgs.racket-lang.org/pkgs-all.json.gz";
const AKKU_INDEX: &str = "https://archive.akkuscm.org/archive/Akku-index.scm";
const RETRY: Duration = Duration::from_secs(120);
/// The most packages a search gives.
const MOST: usize = 60;

/// A package a catalog offers.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CatalogPackage {
    /// The name as a manifest writes it: "json", or for Akku a name such as "(srfi :1)".
    pub name: String,
    pub description: String,
    /// The latest version, for an Akku range such as ^1.2.0; empty for Racket.
    pub version: String,
    /// The packages it depends on.
    #[serde(skip)]
    #[ts(skip)]
    pub depends: Vec<String>,
}

/// A package in the dependency tree.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DepNode {
    pub name: String,
    pub installed: bool,
    /// True when the package shows earlier in the tree, so its own packages are not repeated here.
    pub repeated: bool,
    pub children: Vec<DepNode>,
}

pub type Catalog = HashMap<String, CatalogPackage>;

enum State {
    Unknown,
    Loaded(Arc<Catalog>),
    Failed(Instant),
}

static RACKET: tokio::sync::Mutex<State> = tokio::sync::Mutex::const_new(State::Unknown);
static AKKU: tokio::sync::Mutex<State> = tokio::sync::Mutex::const_new(State::Unknown);

async fn load(state: &tokio::sync::Mutex<State>, url: &str, parse: fn(&str) -> Catalog) -> Option<Arc<Catalog>> {
    let mut state = state.lock().await;
    match &*state {
        State::Loaded(c) => return Some(c.clone()),
        State::Failed(at) if at.elapsed() < RETRY => return None,
        _ => {}
    }
    let catalog = match crate::manuals::get(url).await {
        Some(text) => tokio::task::spawn_blocking(move || parse(&text)).await.ok().filter(|c| !c.is_empty()).map(Arc::new),
        None => None,
    };
    *state = match &catalog {
        Some(c) => State::Loaded(c.clone()),
        None => State::Failed(Instant::now()),
    };
    catalog
}

/// The Racket package catalog. `None` when it cannot be reached.
pub async fn racket() -> Option<Arc<Catalog>> {
    load(&RACKET, RACKET_CATALOG, parse_racket_catalog).await
}

/// The Akku index. `None` when it cannot be reached.
pub async fn akku() -> Option<Arc<Catalog>> {
    load(&AKKU, AKKU_INDEX, parse_akku_index).await
}

/// Reads `pkgs-all.json`: an object from each package's name to its details,
/// whose `dependencies` are names or lists such as ["base", "#:version", "6.3"].
pub fn parse_racket_catalog(json: &str) -> Catalog {
    let Ok(serde_json::Value::Object(all)) = serde_json::from_str(json) else { return Catalog::new() };
    all.into_iter()
        .map(|(name, p)| {
            let depends = p["dependencies"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|d| d.as_str().or_else(|| d.get(0).and_then(|n| n.as_str())).map(String::from))
                .collect();
            let description = p["description"].as_str().unwrap_or_default().trim().to_string();
            (name.clone(), CatalogPackage { name, description, version: String::new(), depends })
        })
        .collect()
}

/// The name an Akku form writes: "chez-srfi" for a string, (srfi :1) as written for a list.
fn akku_name(name: &Sexp) -> String {
    match name {
        Sexp::Str(s) => s.clone(),
        other => other.to_string(),
    }
}

/// Reads `Akku-index.scm`: a `(package (name N) (versions ((version V) (synopsis S) (depends (N R) …)) …))`
/// form per package. The last version listed is the latest.
pub fn parse_akku_index(scm: &str) -> Catalog {
    // The Swank reader keeps the letter of an escape, as Common Lisp does, so Scheme's \n, \t and \r become spaces first.
    let body: String = scm.lines().filter(|l| !l.starts_with("#!")).collect::<Vec<_>>().join("\n").replace("\\n", " ").replace("\\t", " ").replace("\\r", " ");
    let Ok(all) = Sexp::parse(&format!("({body})")) else { return Catalog::new() };
    let field = |form: &Sexp, key: &str| -> Option<Sexp> {
        form.items().iter().find(|f| matches!(f.items().first(), Some(Sexp::Sym(s)) if s == key)).cloned()
    };
    let mut catalog = Catalog::new();
    for p in all.items() {
        if !matches!(p.items().first(), Some(Sexp::Sym(s)) if s == "package") {
            continue;
        }
        let Some(name) = field(p, "name").and_then(|n| n.items().get(1).map(akku_name)) else { continue };
        let Some(latest) = field(p, "versions").and_then(|v| v.items().last().cloned()) else { continue };
        let text = |key: &str| {
            let s = field(&latest, key).and_then(|f| f.items().get(1).and_then(|s| s.as_str().map(String::from))).unwrap_or_default();
            s.split_whitespace().collect::<Vec<_>>().join(" ")
        };
        let depends = field(&latest, "depends").map(|d| d.items()[1..].iter().filter_map(|e| e.items().first().map(akku_name)).collect()).unwrap_or_default();
        catalog.insert(name.clone(), CatalogPackage { name, description: text("synopsis"), version: text("version"), depends });
    }
    catalog
}

/// The packages whose name or description has `query`: a name that is the query
/// first, then names that start with it, then names that have it, then descriptions.
pub fn search(catalog: &Catalog, query: &str) -> Vec<CatalogPackage> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Vec::new();
    }
    let mut found: Vec<(usize, &CatalogPackage)> = catalog
        .values()
        .filter_map(|p| {
            let name = p.name.to_lowercase();
            let rank = if name == q {
                0
            } else if name.starts_with(&q) {
                1
            } else if name.contains(&q) {
                2
            } else if p.description.to_lowercase().contains(&q) {
                3
            } else {
                return None;
            };
            Some((rank, p))
        })
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.name.cmp(&b.1.name)));
    found.into_iter().take(MOST).map(|(_, p)| p.clone()).collect()
}

/// The tree of `roots` and what each depends on, by `depends`. A package shows
/// its own packages the first time only, so a package many depend on is listed
/// once in full, and a cycle ends.
pub fn tree(roots: &[String], depends: &dyn Fn(&str) -> Vec<String>, installed: &dyn Fn(&str) -> bool) -> Vec<DepNode> {
    fn node(name: &str, depends: &dyn Fn(&str) -> Vec<String>, installed: &dyn Fn(&str) -> bool, seen: &mut HashSet<String>) -> DepNode {
        let repeated = !seen.insert(name.to_string());
        let children = if repeated { Vec::new() } else { depends(name).iter().map(|c| node(c, depends, installed, seen)).collect() };
        DepNode { name: name.to_string(), installed: installed(name), repeated, children }
    }
    let mut seen = HashSet::new();
    roots.iter().map(|r| node(r, depends, installed, &mut seen)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_racket_catalog() {
        let c = parse_racket_catalog(
            r##"{"rackunit-lib":{"description":"RackUnit testing framework","dependencies":["base",["testing-util-lib","#:version","1.1"]]},
                "base":{"description":"Racket libraries","dependencies":[]}}"##,
        );
        assert_eq!(c["rackunit-lib"].depends, ["base", "testing-util-lib"]);
        assert_eq!(c["rackunit-lib"].description, "RackUnit testing framework");
        assert!(c["base"].depends.is_empty());
    }

    const AKKU: &str = r#"#!r6rs ; -*- mode: scheme -*-
(import (akku format index))

(package
  (name (srfi :1))
  (versions
    ((version "1.0.0") (synopsis "Old lists") (depends))
    ((version "1.1.0") (synopsis "List\nlibrary") (depends ("chez-srfi" "^0.0.0") ((arvyy interface) "*")))))

(package
  (name "chez-srfi")
  (versions ((version "0.0.0-akku.209") (synopsis "Portable SRFI collection"))))
"#;

    #[test]
    fn reads_the_akku_index_at_each_latest_version() {
        let c = parse_akku_index(AKKU);
        let s1 = &c["(srfi :1)"];
        assert_eq!((s1.version.as_str(), s1.description.as_str()), ("1.1.0", "List library"));
        assert_eq!(s1.depends, ["chez-srfi", "(arvyy interface)"]);
        assert_eq!(c["chez-srfi"].version, "0.0.0-akku.209");
        assert!(c["chez-srfi"].depends.is_empty());
    }

    #[test]
    fn search_puts_names_before_descriptions() {
        let c = parse_racket_catalog(
            r#"{"json":{"description":"JSON"},"json-pointer":{"description":"pointers"},"yaml":{"description":"Reads YAML and JSON"},"x-json":{"description":""}}"#,
        );
        let names: Vec<String> = search(&c, "json").into_iter().map(|p| p.name).collect();
        assert_eq!(names, ["json", "json-pointer", "x-json", "yaml"]);
        assert!(search(&c, " ").is_empty());
    }

    #[test]
    fn the_tree_lists_a_shared_package_in_full_once_and_ends_cycles() {
        let edges: HashMap<&str, Vec<String>> =
            HashMap::from([("app", vec!["base".into(), "lib".into()]), ("lib", vec!["base".into(), "app".into()]), ("base", vec![])]);
        let depends = |n: &str| edges.get(n).cloned().unwrap_or_default();
        let t = tree(&["lib".into(), "base".into(), "gone".into()], &depends, &|n| n != "gone");
        assert_eq!(t[0].name, "lib");
        assert_eq!(t[0].children.iter().map(|c| (c.name.as_str(), c.repeated)).collect::<Vec<_>>(), [("base", false), ("app", false)]);
        let app = &t[0].children[1];
        assert_eq!(app.children.iter().map(|c| (c.name.as_str(), c.repeated)).collect::<Vec<_>>(), [("base", true), ("lib", true)]);
        assert!(t[1].repeated, "base shows in full under lib, so not again");
        assert!(!t[2].installed && t[2].children.is_empty());
    }
}
