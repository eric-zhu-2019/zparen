//! The Racket and Chez Scheme manuals, read online. The Racket docs' search
//! index names each documented binding's page and the modules that provide it.
//! The summary of the Chez Scheme User's Guide names each Chez form's page, in
//! that guide or in The Scheme Programming Language. Each index is fetched the
//! first time a name is looked up and kept in memory. The Docs panel shows the
//! page itself from the site.

use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::sync::Arc;
use std::time::{Duration, Instant};
use ts_rs::TS;

const RACKET_DOCS: &str = "https://docs.racket-lang.org/";
const RACKET_INDEX: &str = "https://docs.racket-lang.org/search/plt-index.js";
const CSUG: &str = "https://cisco.github.io/ChezScheme/csug10.0/";
const TSPL: &str = "https://www.scheme.com/tspl4/";
/// After a failed fetch, how long to wait before trying again.
const RETRY: Duration = Duration::from_secs(120);
/// The most pages given for one name.
const MOST: usize = 12;

/// A manual's page about a name.
#[derive(Debug, Clone, Serialize, TS, PartialEq)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ManualPage {
    pub url: String,
    /// The modules that provide the name, such as racket/base; none in Chez Scheme.
    pub from: Vec<String>,
    /// What the name is, such as "procedure" or "syntax".
    pub kind: String,
}

type Index = HashMap<String, Vec<ManualPage>>;

enum State {
    Unknown,
    Loaded(Arc<Index>),
    Failed(Instant),
}

static RACKET: tokio::sync::Mutex<State> = tokio::sync::Mutex::const_new(State::Unknown);
static CHEZ: tokio::sync::Mutex<State> = tokio::sync::Mutex::const_new(State::Unknown);

fn client() -> &'static reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(40))
            .connect_timeout(Duration::from_secs(5))
            .user_agent(concat!("ZParen/", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap_or_default()
    })
}

/// The text at URL. The Racket index is 23 MB, and 3 MB compressed.
pub(crate) async fn get(url: &str) -> Option<String> {
    let response = client().get(url).header("Accept-Encoding", "gzip").send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let gzip = response.headers().get("content-encoding").is_some_and(|v| v.as_bytes() == b"gzip");
    let bytes = response.bytes().await.ok()?;
    if !gzip {
        return String::from_utf8(bytes.to_vec()).ok();
    }
    let mut text = String::new();
    flate2::read::GzDecoder::new(&bytes[..]).read_to_string(&mut text).ok()?;
    Some(text)
}

async fn index(state: &tokio::sync::Mutex<State>, url: &str, parse: fn(&str) -> Index) -> Option<Arc<Index>> {
    let mut state = state.lock().await;
    match &*state {
        State::Loaded(index) => return Some(index.clone()),
        State::Failed(at) if at.elapsed() < RETRY => return None,
        _ => {}
    }
    let index = match get(url).await {
        Some(text) => tokio::task::spawn_blocking(move || parse(&text)).await.ok().filter(|i| !i.is_empty()),
        None => None,
    };
    *state = match &index {
        Some(index) => State::Loaded(Arc::new(index.clone())),
        None => State::Failed(Instant::now()),
    };
    index.map(Arc::new)
}

/// Reads `plt-index.js`. Each binding is a line such as
/// `["map",">reference/pairs.html#…",[html],["racket/base","racket"],…,["Racket"],…,"procedure",false],`,
/// where `>` stands for the docs' root. Entries that are not bindings, and Rhombus's, are left out.
pub fn parse_racket_index(js: &str) -> Index {
    let mut index = Index::new();
    for line in js.lines() {
        if !line.starts_with("[\"") {
            continue;
        }
        let Ok(serde_json::Value::Array(e)) = serde_json::from_str(line.trim_end().trim_end_matches(',')) else { continue };
        let (Some(name), Some(url), Some(from)) = (e[0].as_str(), e.get(1).and_then(|u| u.as_str()), e.get(3).and_then(|f| f.as_array())) else {
            continue;
        };
        if name.is_empty() || e.get(6).and_then(|l| l.as_array()).is_some_and(|l| !l.iter().any(|l| l == "Racket")) {
            continue;
        }
        let url = match url.strip_prefix('>') {
            Some(rest) => format!("{RACKET_DOCS}{rest}"),
            None => url.to_string(),
        };
        let from = from.iter().filter_map(|m| m.as_str().map(String::from)).collect();
        let kind = e.get(9).and_then(|k| k.as_str()).unwrap_or_default().to_string();
        index.entry(name.to_string()).or_default().push(ManualPage { url, from, kind });
    }
    index
}

/// The pages for a Racket name, best first. `modules` is what the Racket server's
/// `zparen::doc-modules` gives: "lib" and the modules the name comes from, which
/// put the pages from those modules first; "local" for a name the project defines,
/// which has no page; or nothing, when the name is not bound, which puts Racket's
/// own libraries first. `None` when the docs cannot be reached.
pub async fn racket(name: &str, modules: &[String]) -> Option<Vec<ManualPage>> {
    if modules.first().is_some_and(|m| m == "local") {
        return Some(Vec::new());
    }
    let index = index(&RACKET, RACKET_INDEX, parse_racket_index).await?;
    Some(rank(index.get(name).cloned().unwrap_or_default(), modules))
}

pub fn rank(mut pages: Vec<ManualPage>, modules: &[String]) -> Vec<ManualPage> {
    let wanted: Vec<&String> = modules.iter().skip_while(|m| *m == "lib").collect();
    let score = |p: &ManualPage| -> usize {
        if let Some(i) = wanted.iter().position(|m| p.from.contains(m)) {
            return i;
        }
        let base = wanted.len();
        if p.from.iter().any(|m| m == "racket" || m == "racket/base") {
            base
        } else if p.from.iter().any(|m| m.starts_with("racket/")) {
            base + 1
        } else {
            base + 2
        }
    };
    pages.sort_by_key(score);
    pages.truncate(MOST);
    pages
}

/// Reads the summary of the Chez Scheme User's Guide, a table row per form:
/// `<tr><td nowrap><tt>(map&nbsp;<i>procedure</i>…)</tt></td><td>procedure</td><td align=right><a href="…">117</a></td></tr>`.
/// A form in The Scheme Programming Language links there. The first row of a name wins.
pub fn parse_chez_summary(html: &str) -> Index {
    let mut index = Index::new();
    for row in html.split("<tr>").skip(1) {
        let Some(tt) = row.split_once("<tt>").and_then(|(_, r)| r.split_once("</tt>")).map(|(t, _)| t) else { continue };
        // A raw < starts a tag and a raw & an entity, so the name ends at a space, a ) or a tag; then its entities are read.
        let form = tt.strip_prefix('(').unwrap_or(tt);
        let cut = [form.find("&nbsp;"), form.find(')'), form.find('<')].into_iter().flatten().min().unwrap_or(form.len());
        let name = form[..cut].replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&");
        let Some(href) = row.split_once("href=\"").and_then(|(_, r)| r.split_once('"')).map(|(h, _)| h) else { continue };
        let kind = row.split("<td>").nth(1).and_then(|k| k.split_once("</td>")).map(|(k, _)| k.to_string()).unwrap_or_default();
        let url = if let Some(rest) = href.strip_prefix("http://scheme.com/tspl4/") {
            format!("{TSPL}{}", rest.trim_start_matches("./"))
        } else {
            format!("{CSUG}{}", href.trim_start_matches("./"))
        };
        if name.is_empty() || index.contains_key(&name) {
            continue;
        }
        index.insert(name, vec![ManualPage { url, from: Vec::new(), kind }]);
    }
    index
}

/// The page for a Chez Scheme name. `None` when the manual cannot be reached.
pub async fn chez(name: &str) -> Option<Vec<ManualPage>> {
    let index = index(&CHEZ, &format!("{CSUG}summary.html"), parse_chez_summary).await?;
    Some(index.get(name).cloned().unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    const RACKET_LINES: &str = r#"var plt_search_data = [
["map",">reference/pairs.html#%28def._map%29",[0,[1,"map"]],["racket/base","racket"],"base",0,["Racket"],false,false,"procedure",false],
["map",">r5rs/r5rs-std/r5rs-Z-H-9.html#%25_idx_580",[0,[1,"map"]],["r5rs"],"r5rs",0,["Racket"],false,false,"procedure",false],
["map",">htdp-langs/advanced.html#%28def._map%29",[0,[1,"map"]],["lang/htdp-advanced"],"htdp",0,["Racket"],false,false,"procedure",false],
["map",">rhombus-reference/map.html",[0,"map"],["rhombus"],"rhombus",0,["Rhombus"],false,false,"procedure",false],
["map",">guide/lists.html#%28tech._map%29","map",false,"base",0,["Racket"],false,false,"terminology",false],
["first",">reference/pairs.html#%28def._first%29",[0,[1,"first"]],["racket/list","racket"],"base",0,["Racket"],false,false,"procedure",false],
["first",">htdp-langs/beginner.html#%28def._first%29",[0,[1,"first"]],["lang/htdp-beginner"],"htdp",0,["Racket"],false,false,"procedure",false],
["read-json",">json/index.html#%28def._read-json%29",[0,[1,"read-json"]],["json"],"base",0,["Racket"],false,false,"procedure",false],
];"#;

    fn urls(pages: &[ManualPage]) -> Vec<&str> {
        pages.iter().map(|p| p.url.trim_start_matches(RACKET_DOCS)).collect()
    }

    #[test]
    fn reads_the_racket_index_without_terms_or_rhombus() {
        let index = parse_racket_index(RACKET_LINES);
        let map = &index["map"];
        assert_eq!(urls(map), ["reference/pairs.html#%28def._map%29", "r5rs/r5rs-std/r5rs-Z-H-9.html#%25_idx_580", "htdp-langs/advanced.html#%28def._map%29"]);
        assert_eq!(map[0].from, ["racket/base", "racket"]);
        assert_eq!(map[0].kind, "procedure");
        assert_eq!(index["read-json"][0].from, ["json"]);
    }

    #[test]
    fn the_module_a_name_comes_from_puts_its_page_first() {
        let index = parse_racket_index(RACKET_LINES);
        let ranked = |name: &str, modules: &[&str]| {
            let modules: Vec<String> = modules.iter().map(|m| m.to_string()).collect();
            rank(index[name].clone(), &modules).into_iter().map(|p| p.from[0].clone()).collect::<Vec<_>>()
        };
        assert_eq!(ranked("map", &["lib", "r5rs"])[0], "r5rs");
        assert_eq!(ranked("map", &["lib", "racket/base", "racket/private/map"])[0], "racket/base");
        assert_eq!(ranked("first", &[])[0], "racket/list", "an unbound name prefers Racket's own libraries");
        assert_eq!(ranked("first", &["lib", "lang/htdp-beginner"])[0], "lang/htdp-beginner");
    }

    const CHEZ_ROWS: &str = r#"<table>
 <tr><td nowrap><tt>(map&nbsp;<i>procedure</i>&nbsp;<i>list<sub>1</sub></i>&nbsp;...)</tt></td><td>procedure</td><td align=right><a href="http://scheme.com/tspl4/./control.html#./control:s30">117</a></td></tr>
 <tr><td nowrap><tt>(define&nbsp;<i>var</i>&nbsp;<i>expr</i>)</tt></td><td>syntax</td><td align=right><a href="http://scheme.com/tspl4/./binding.html#./binding:s24">100</a></td></tr>
 <tr><td nowrap><tt>(define&nbsp;<i>var</i>)</tt></td><td>syntax</td><td align=right><a href="http://scheme.com/tspl4/./binding.html#./binding:s99">100</a></td></tr>
 <tr><td nowrap><tt>(fluid-let&nbsp;((<i>var</i>&nbsp;<i>expr</i>)&nbsp;...)&nbsp;<i>body</i>)</tt></td><td>syntax</td><td align=right><a href="./binding.html#./binding:s19">120</a></td></tr>
 <tr><td nowrap><tt>else</tt></td><td>syntax</td><td align=right><a href="http://scheme.com/tspl4/./control.html#./control:s16">112</a></td></tr>
 <tr><td nowrap><tt>(&lt;=&nbsp;<i>real<sub>1</sub></i>&nbsp;...)</tt></td><td>procedure</td><td align=right><a href="http://scheme.com/tspl4/./objects.html#./objects:s16">170</a></td></tr>
 <tr><td nowrap><tt>(void)</tt></td><td>procedure</td><td align=right><a href="./control.html#./control:s1">7</a></td></tr>
</table>"#;

    #[test]
    fn reads_the_chez_summary() {
        let index = parse_chez_summary(CHEZ_ROWS);
        let url = |name: &str| index.get(name).map(|p| p[0].url.as_str());
        assert_eq!(url("map"), Some("https://www.scheme.com/tspl4/control.html#./control:s30"));
        assert_eq!(url("define"), Some("https://www.scheme.com/tspl4/binding.html#./binding:s24"), "the first row wins");
        assert_eq!(url("fluid-let"), Some("https://cisco.github.io/ChezScheme/csug10.0/binding.html#./binding:s19"));
        assert_eq!(url("else"), Some("https://www.scheme.com/tspl4/control.html#./control:s16"));
        assert_eq!(url("<="), Some("https://www.scheme.com/tspl4/objects.html#./objects:s16"));
        assert_eq!(url("void"), Some("https://cisco.github.io/ChezScheme/csug10.0/control.html#./control:s1"));
        assert_eq!(index["map"][0].kind, "procedure");
    }
}
