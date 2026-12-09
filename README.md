# ZParen

ZParen is a Common Lisp IDE for macOS, built on SBCL. You work in one live
image: evaluate a form, click the result to inspect the real object, stop in
the debugger, fix the code, and restart the frame that failed.
Claude and Codex can work in the same image, from the built-in assistant or
over MCP.

<p align="center">
  <a href="https://github.com/eric-zhu-2019/zparen/releases/latest"><img src="https://img.shields.io/github/v/release/eric-zhu-2019/zparen?label=release&color=2f855a" alt="Latest release"/></a>
  <a href="https://github.com/eric-zhu-2019/zparen/releases"><img src="https://img.shields.io/github/downloads/eric-zhu-2019/zparen/total?color=blue" alt="Downloads"/></a>
  <a href="https://github.com/eric-zhu-2019/zparen/actions/workflows/release.yml"><img src="https://github.com/eric-zhu-2019/zparen/actions/workflows/release.yml/badge.svg" alt="Release build"/></a>
  <a href="https://eric-zhu-2019.github.io/zparen/docs/getting-started.html"><img src="https://img.shields.io/badge/Docs-zparen-0b7285?style=flat&logo=readthedocs&logoColor=white" alt="Docs"/></a>
  <a href="https://eric-zhu-2019.github.io/zparen/docs/learn.html"><img src="https://img.shields.io/badge/Learn-Common%20Lisp-7c3aed?style=flat" alt="Learn Lisp"/></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue" alt="License: MIT"/></a>
  <img src="https://img.shields.io/badge/macOS-13%2B%20·%20Apple%20silicon-000000?style=flat&logo=apple&logoColor=white" alt="macOS 13+, Apple silicon"/>
</p>

![The REPL beside the debugger, with its restarts and backtrace, and the inspector on the right](docs/screenshots/debugger.png)

## Major features

- **No setup.** The app includes SBCL and Swank. Open a project folder, and
  Lisp starts.
- **A live REPL.** Results are real objects. Click one to use it again, or
  inspect it. The REPL can follow the package of the file you edit.
- **A debugger in plain words.** It says what went wrong, offers the ways to
  go on as buttons, and restarts the failed frame after you fix the code.
  Breakpoints and stepping stop the code where you choose.
- **Vim and Emacs keys for Lisp.** Vim takes `rect-shape` as one word, SLIME's
  Emacs sequences work, and parinfer keeps the parentheses balanced.
- **Checking as you type.** SBCL's warnings show on the code, and the status
  bar shows the argument list.
- **An AI assistant in your image.** Claude or Codex, with an API key or your
  own Claude Code or Codex login, or a local model on Ollama or LM Studio.
  Answers show as formatted text, and each
  code block has Copy, Insert and Eval. A right-click in the editor or the
  REPL explains the code or asks about it.
- **MCP for outside agents.** Claude Code and other MCP clients use the same
  tools as the assistant, in the same Lisp.
- **A Common Lisp course.** 28 lessons with FiveAM checks, four projects, and
  your progress kept in git.
- **Real projects.** Plain ASDF systems with Quicklisp, ocicl, qlot or vendored
  dependencies, tests as a tree, and startup images.
- **Coalton, plugins and themes.** Coalton types on hover, plugins written in
  Common Lisp, and themes as JSON files.
- **Updates in the app.** Signed and notarized releases, and updates installed
  from ZParen ▸ Check for Updates….

## Goal

I am very interested in Common Lisp. But I found it hard to set up Emacs or Vim
so that they are easy to use for Lisp. After an upgrade, I often had to find
the cause of strange errors, and that was frustrating.

So I decided to make an IDE that works the way I like:

1. Vim keys come first.
2. Emacs keys that make Lisp easy to edit.
3. An AI assistant from the first day.
4. MCP, so that external AI tools can work with ZParen.
5. Helpful tools.
6. Quicklisp, ocicl and qlot to manage packages.

Three decisions follow from that goal:

- **It works without setup.** The app includes SBCL and Swank. When you open
  a project folder, Lisp starts.
- **AI runs code in your Lisp, not in a copy.** Each project has one SBCL
  process. Your REPL, the built-in assistant and Claude Code over MCP all
  send code to it. If Claude Code defines a function, you can call it in the
  REPL at once, and the assistant can use the systems you loaded.
- **Projects are plain ASDF systems.** Dependencies come from Quicklisp,
  ocicl, qlot or a vendor folder. ZParen adds no files of its own, so the
  project builds the same way without ZParen.

## What it does

| Area | What you get | Read more |
| --- | --- | --- |
| Run and debug | A REPL of live objects that can follow the package of the file you edit, an inspector, a debugger that says what went wrong in plain words, with restarts and Restart Frame, breakpoints, stepping, trace, profile, tests and macroexpansion | [Run and debug](docs/run-and-debug.md) |
| Edit | Vim keys that take a Lisp symbol such as `rect-shape` as one word, SLIME's Emacs sequences, parinfer, structural editing, rename across the project, checking as you type, go to definition, a right-click menu in the editor and the REPL that asks the assistant about the selection, split panes and a git gutter | [Edit code](docs/editing.md) |
| Projects | ASDF systems with Quicklisp, ocicl, qlot or vendored dependencies, a dependency editor, builds and startup images | [Projects](docs/projects.md) |
| Coalton | Coalton projects, `.ct` and `.coal` files, types on hover, and type errors on the expression Coalton blames | [Coalton](docs/coalton.md) |
| Scheme | Chez Scheme and Racket projects with the same editor, a REPL, completion, argument lists, the debugger, their manuals in the Docs panel, Racket packages and `rackunit` tests | [Chez Scheme and Racket](docs/scheme.md) |
| Learn | A course from your first form to a query compiler, after *ANSI Common Lisp* and *On Lisp*: 28 lessons with a file and FiveAM tests each, four projects from lesson 16 on (a spreadsheet, an inventory to debug, a test framework, a query engine), and a git branch per lesson that records your progress | [Learn Lisp](docs/learn.md) |
| Panels | The Learn panel, the assistant, Documentation and the Inspector share the right side, with a tab for each view you opened, so you can go back to one as you left it | [Run and debug](docs/run-and-debug.md#repl-and-inspector) |
| AI | An assistant that works in your image and answers with Claude or Codex, through an API key or your own Claude Code or Codex login, or with a local model on Ollama, LM Studio or another OpenAI-compatible server, answers formatted as Markdown with Copy, Insert and Eval on each code block, and an MCP server for Claude Code | [Assistant and MCP](docs/assistant.md) |
| Extend | Plugins written in Common Lisp, and themes as JSON files | [Plugins](docs/plugins.md) |

![Checking as you type: SBCL's warning marks the undefined variable, and the status bar shows the argument list](docs/screenshots/live-check.png)

## Install

Download `ZParen_<version>_aarch64.dmg` from the
[latest release](https://github.com/eric-zhu-2019/zparen/releases/latest),
open it, and drag ZParen to Applications. It needs a Mac with Apple silicon
and macOS 13 or later. Releases are signed with a Developer ID and notarized
by Apple, and they carry their own SBCL, so you do not need to install one.

ZParen checks for a newer release when it starts, and from ZParen ▸ Check
for Updates…. It installs the update and restarts when you agree. Releases up
to 0.1.8 cannot do this, so download the next disk image once by hand.

On x86-64 Linux with glibc 2.39 or later, such as Ubuntu 24.04, Debian 13 or
Fedora 40, use the AppImage, the `.deb` or the `.rpm` from the same release.
They also carry SBCL, and the AppImage updates itself.
[Getting started](docs/getting-started.md#linux) says how to install each.

[Getting started](docs/getting-started.md) covers the first start and the
keys to learn first. To build from the source, see
[Develop and release](docs/development.md).

## Architecture

```mermaid
flowchart TB
  subgraph app["ZParen.app"]
    direction TB
    subgraph ui["Web UI, src/"]
      direction LR
      editor["Editor<br/>CodeMirror 6"]
      panels["REPL, debugger<br/>and panels"]
      chat["Assistant chat"]
      store["store.ts<br/>UI state"]
      editor & panels & chat <--> store
    end
    subgraph core["Rust core"]
      direction TB
      wb["Workbench"]
      local["Files, git,<br/>search, docs"]
      assistant["Assistant<br/>Claude, OpenAI,<br/>Claude Code, Codex"]
      mcp["MCP server"]
      tools["Lisp tools"]
      session["Session<br/>runs SBCL"]
      wb --> local & assistant & session
      assistant --> tools
      mcp --> tools
      tools --> session
    end
    store <-- "Tauri IPC" --> wb
  end
  apis["Claude and<br/>OpenAI APIs"]
  agents["Claude Code, Codex,<br/>MCP clients"]
  sbcl["SBCL image<br/>Swank, your code"]
  dev["zparen-dev<br/>browser bridge"]
  assistant <-- "HTTPS" --> apis
  assistant -- "runs, with your login" --> agents
  agents --> mcp
  session <-- "Swank socket" --> sbcl
  dev -.-> wb
```

The UI never talks to Lisp directly. It sends typed requests to the Workbench
in Rust and renders the events that come back. The TypeScript types for both
are generated from the Rust ones into `src/protocol`.

The Workbench owns one SBCL process and talks to it over Swank, the protocol
SLIME uses. ZParen's own Lisp code in `resources/lisp` loads into that image
beside Swank, and so do your project and your plugins.

The assistant and outside agents reach the image through the same tools, so
what they evaluate is what you see in the REPL. In development, `zparen-dev`
serves the same Workbench over a WebSocket. That lets the UI run in a browser,
where the end-to-end tests drive it.

[How ZParen is built](docs/architecture.md) explains why it is designed this
way: why Swank, why a cached core, and how one request type serves every
caller.

Where the code lives:

| Path | What it holds |
| --- | --- |
| `src/` | The UI: React components in `ui/`, the CodeMirror editor in `editor/`, and a Lisp reader for the editor in `lisp/` |
| `src/protocol/` | TypeScript types generated from the Rust requests, responses and events |
| `crates/zparen-core/` | The Workbench: the SBCL session and Swank client, projects, files, git, search, docs, the assistant and the MCP server |
| `src-tauri/` | The Mac app: the window, menus, updates, and the IPC bridge to the Workbench |
| `crates/zparen-dev/` | The Workbench over a WebSocket, for the browser and the end-to-end tests |
| `crates/parinfer-wasm/` | parinfer-rust's engine, built to WebAssembly |
| `resources/lisp/` | ZParen's Lisp side: tools, breakpoints, tests, plugins, and the script that builds the cached core |
| `resources/swank/` | Swank, vendored from SLIME 2.30 |
| `e2e/` | Playwright tests that drive the real UI in WebKit |

## Tech stack

| Layer | Technology | Why this one |
| --- | --- | --- |
| App shell | [Tauri 2](https://tauri.app) | It uses the WebKit that macOS already has, so the app ships no browser engine, and its backend is Rust |
| Backend | Rust (edition 2024), tokio, axum, reqwest with rustls | Rust owns the processes, sockets and files, and one async runtime serves the UI, the MCP server and the assistant |
| UI | React 19, TypeScript, zustand, Vite | One store holds the UI state, and the types it exchanges with Rust are generated, not written twice |
| Editor | CodeMirror 6, `@replit/codemirror-vim` | A full Vim emulation, and an editor that takes Lisp-aware extensions |
| Parentheses | parinfer-rust in WebAssembly | The engine other editors use, run inside each edit so that one undo reverts both |
| Lisp | SBCL, Swank from SLIME 2.30, ASDF | Swank already has completion, the debugger, the inspector and cross-references |
| Packages | Quicklisp, ocicl, qlot | Each project keeps the manager it already uses |
| Search | ripgrep's crates (`ignore`, `grep-searcher`) | The same `.gitignore` rules as `rg` |
| AI | Anthropic Messages API, OpenAI Responses API, the `claude` and `codex` commands, MCP over Streamable HTTP (`rmcp`) | Replies stream over HTTPS or from the agent's JSON output, and the assistant and MCP share one tool table |
| Tests | Rust tests against a real SBCL, Vitest, Playwright on WebKit | Each layer is tested where it runs, and the UI in the engine the app uses |
| Release | GitHub Actions, Developer ID signing, Apple notarization | A version tag builds, signs, notarizes and publishes the disk image |

Without tests and generated code, ZParen is about 12,200 lines of TypeScript,
6,900 lines of Rust and 2,100 lines of Common Lisp.

## Documentation

| Document | For |
| --- | --- |
| [Getting started](docs/getting-started.md) | Installing, the first start, and the first keys to learn |
| [Run and debug](docs/run-and-debug.md) | The REPL, inspector, debugger, tools, tests and documentation |
| [Edit code](docs/editing.md) | Keys, Vim and Emacs bindings, structural editing, checking as you type, search and files |
| [Projects](docs/projects.md) | Opening and creating projects, dependency managers, systems and startup images |
| [Coalton](docs/coalton.md) | Coalton projects and files, types, the manual, and type errors |
| [Chez Scheme and Racket](docs/scheme.md) | Scheme projects, their libraries, packages and tests, and what works in them |
| [Learn Lisp](docs/learn.md) | The course: lessons, exercises, checks, and progress in git |
| [Assistant and MCP](docs/assistant.md) | Claude, OpenAI, Claude Code and Codex in the app, and Claude Code over MCP |
| [Plugins](docs/plugins.md) | Extending ZParen in Common Lisp |
| [How ZParen is built](docs/architecture.md) | The design and the reasons behind it |
| [Develop and release](docs/development.md) | Building from the source, the checks, and shipping a release |
| [Built with Claude Code](docs/built-with-claude-code.md) | How Claude Code built ZParen, and the skills and agents it used |

## How it was built

I built ZParen from scratch with Claude Code, and chose Rust and Tauri for the
app after some experiments. Some people may ask why I did not write all of it
in Lisp. In my opinion, it is better to use the right tool for each job.
[Built with Claude Code](docs/built-with-claude-code.md) tells the story.

## License

ZParen is MIT licensed. See [LICENSE](LICENSE). It includes Swank from
[SLIME](https://github.com/slime/slime) in `resources/swank`, which is in the
public domain, and the parinfer engine from
[parinfer-rust](https://github.com/eraserhd/parinfer-rust) in
`crates/parinfer-wasm`, which is ISC licensed.

Release builds carry the
[Common Lisp Community Spec](https://cl-community-spec.github.io), which is
MIT licensed, copyright 2022 cl-community-spec. It is made from the draft
ANSI standard's sources, which are in the public domain.
