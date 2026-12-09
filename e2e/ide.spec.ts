import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { KEY, MAC, shown } from "./keys";

const shots = (page: Page, name: string) => page.screenshot({ path: `e2e/.results/${name}.png` });

// Playwright's toHaveText collapses whitespace, so indentation checks read the exact text.
const activeLineText = (page: Page) => page.locator(".editor-host .cm-activeLine").evaluate((el) => el.textContent ?? "");

async function fresh(page: Page) {
  await page.goto("/");
  const welcome = page.getByText("A live Common Lisp workbench on SBCL.");
  await expect(welcome.or(page.locator(".workspace"))).toBeVisible();
  if (await page.locator(".workspace").isVisible()) {
    await page.keyboard.press("ControlOrMeta+Shift+P");
    await page.getByPlaceholder("Type a command…").fill("Close Project");
    await expect(page.locator(".palette .item.selected")).toContainText("Close Project");
    await page.keyboard.press("Enter");
  }
  await expect(welcome).toBeVisible();
  // The getting-started list would cover controls the tests click; one test opens it on purpose.
  await page.evaluate(() => localStorage.setItem("zparen.tour", JSON.stringify({ done: [], dismissed: true })));
}

async function replEval(page: Page, form: string) {
  await page.getByTestId("repl-input").locator(".cm-content").click();
  await page.keyboard.press(KEY.docEnd);
  await page.keyboard.type(form);
  await page.keyboard.press("Enter");
}

/** Leaves the debugger's error: Abort, or Back to the earlier error at a deeper level. */
const abortDebugger = (page: Page) => page.getByTestId("debugger-actions").getByRole("button", { name: /^(Abort|Back to the earlier error)/ }).click();

/** The text after the REPL's last prompt. */
const replInputText = (page: Page) =>
  page.evaluate(() => {
    const text = (window as unknown as { zenRepl: { state: { doc: { toString(): string } } } }).zenRepl.state.doc.toString();
    return text.slice(text.lastIndexOf("> ") + 2);
  });

test("new project, evaluate, debug and inspect", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await shots(page, "01-welcome");

  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-demo");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();

  await expect(page.locator(".tab.active")).toHaveText(/main\.lisp/);
  await expect(page.locator(".system .name").first()).toHaveText("zen-demo");
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await shots(page, "02-project");

  await page.locator(".system").first().getByRole("button", { name: "Load" }).click();
  await expect(page.getByText("load zen-demo: done")).toBeVisible({ timeout: 60_000 });

  await page.locator(".cm-line", { hasText: "(format nil" }).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator(".cm-inline-result")).toHaveText(/ZEN-DEMO::GREET|GREET/);

  await replEval(page, '(zen-demo:greet "Lisp")');
  const result = page.locator(".presentation", { hasText: '"Hello, Lisp!"' });
  await expect(result).toBeVisible();
  await result.click({ modifiers: ["ControlOrMeta"] });
  await expect(page.getByTestId("inspector-title")).toContainText("STRING");
  await expect(page.getByTestId("inspector-body")).toContainText("#\\H");
  await shots(page, "03-repl-inspector");

  await page.getByTestId("repl-input").locator(".cm-content").click();
  await page.keyboard.press(KEY.docEnd);
  await page.keyboard.type("(length ");
  await result.click();
  await expect(page.locator(".repl-buffer .repl-ref")).toHaveText('"Hello, Lisp!"');
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator(".presentation", { hasText: /^12$/ }), "the clicked result is the object itself").toBeVisible();

  const repl = page.getByTestId("repl-input").locator(".cm-content");
  await repl.click();
  await page.keyboard.press(KEY.docEnd);
  await page.keyboard.type("(defun twice (x)");
  await page.keyboard.press("Enter");
  await page.keyboard.type("(* 2 x");
  await expect.poll(() => replInputText(page), {
    message: "Enter inside the form opens a line indented past the prompt, and parinfer keeps the closers at the end",
  }).toBe(`(defun twice (x)\n${" ".repeat("CL-USER> ".length + 2)}(* 2 x))`);
  await shots(page, "10-repl-multiline");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator(".presentation", { hasText: "TWICE" })).toBeVisible();
  await replEval(page, "(twice 21)");
  await expect(page.locator(".presentation", { hasText: /^42$/ })).toBeVisible();

  // A right-click in the REPL acts on what was clicked: an earlier input, or a result.
  const replMenu = page.getByRole("menu");
  await page.locator(".repl-buffer .cm-line", { hasText: "CL-USER> (twice 21)" }).getByText("twice", { exact: false }).last().click({ button: "right" });
  await expect(replMenu.getByRole("menuitem")).toHaveText(["Explain This Input", "Ask Assistant About It…", "Copy to Input", "Go to Definition", "Find References", "Show Documentation", "Inspect", "Trace Function", "Clear REPL"]);
  await shots(page, "11-repl-menu");
  await replMenu.getByRole("menuitem", { name: "Copy to Input" }).click();
  await expect.poll(() => replInputText(page), { message: "Copy to Input puts the earlier input at the prompt" }).toBe("(twice 21)");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  // A click leaves the selection ⌘A made in the transcript; a right-click in it would act on the selection.
  await page.locator(".repl-buffer .cm-line").last().click();
  await page.locator(".presentation", { hasText: /^42$/ }).click({ button: "right" });
  await expect(replMenu.getByRole("menuitem", { name: "Use in Input" })).toBeVisible();
  expect(await replInputText(page), "a right-click on a result does not put it in the input").toBe("");
  await replMenu.getByRole("menuitem", { name: "Inspect Result" }).click();
  await expect(page.getByTestId("inspector-title")).toContainText(/42|INTEGER|FIXNUM/);

  await expect(page.locator(".repl-buffer .cm-line", { hasText: "CL-USER> (twice 21)" }), "the prompt and input stay in the transcript").toBeVisible();
  await page.locator(".repl-buffer .cm-line", { hasText: "load zen-demo: done" }).click();
  await page.keyboard.type("(+ 2 3)");
  await expect.poll(() => replInputText(page), { message: "typing in the transcript goes to the prompt" }).toBe("(+ 2 3)");
  await page.keyboard.press("Enter");
  await expect(page.locator(".presentation", { hasText: /^5$/ })).toBeVisible();

  await replEval(page, "(in-package :zen-demo)");
  await expect.poll(() => page.evaluate(() => (window as unknown as { zenRepl: { state: { doc: { toString(): string } } } }).zenRepl.state.doc.toString()), {
    message: "the prompt names the new package",
  }).toMatch(/ZEN-DEMO> $/);
  await replEval(page, "(package-name *package*)");
  await expect(page.locator(".repl-buffer .cm-line", { hasText: "ZEN-DEMO> (package-name *package*)" })).toBeVisible();
  await expect(page.locator(".presentation", { hasText: /^"(ZEN-DEMO|COMMON-LISP-USER)"$/ }), "the next form runs in the package the prompt names").toHaveText('"ZEN-DEMO"');
  await replEval(page, "(in-package :cl-user)");

  await replEval(page, "(read-line)");
  await expect.poll(() => replInputText(page), { message: "no prompt while Lisp reads a line" }).not.toContain("CL-USER");
  await page.keyboard.type("hello there");
  await page.keyboard.press("Enter");
  await expect(page.locator(".presentation", { hasText: '"hello there"' }), "the typed line is what read-line returns").toBeVisible();
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^hello there$/ }), "the answer stays in the transcript without a prompt").toBeVisible();
  await page.locator(".repl-buffer .cm-line", { hasText: "CL-USER> (twice 21)" }).click();
  await page.keyboard.press("Enter");
  await expect.poll(() => replInputText(page), { message: "Enter on an earlier input copies it to the prompt" }).toBe("(twice 21)");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await expect.poll(() => replInputText(page), { message: "select all and delete only clears the input" }).toBe("");

  await replEval(page, "(error \"broken ~a\" 42)");
  await expect(page.getByTestId("debugger")).toBeVisible();
  await expect(page.locator(".repl-condition", { hasText: "broken 42" })).toBeVisible();
  await shots(page, "04-debugger");
  await abortDebugger(page);
  await expect(page.getByTestId("debugger")).toHaveCount(0);

  await replEval(page, "(step (zen-demo::main))");
  const stepper = page.getByTestId("stepper");
  await expect(stepper, "step opens the stepper, not an error").toContainText("(ZEN-DEMO:MAIN)");
  await page.keyboard.press("F7");
  await expect(stepper).toContainText('(GREET "world")');
  await expect(page.locator(".editor-host .cm-debug-form"), "the stepped call is marked in its file").toHaveText('(greet "world")');
  await expect(page.locator(".tab.active")).toHaveText(/main\.lisp/);
  await shots(page, "11-stepping");
  await page.keyboard.press("F7");
  // GREET's constant FORMAT compiles to no call, so the next stop is back in MAIN.
  await expect(stepper).toContainText("(WRITE-LINE (GREET");
  await expect(page.locator(".editor-host .cm-debug-form"), "the mark follows each step").toHaveText('(write-line (greet "world"))');
  await page.keyboard.press("F9");
  await expect(stepper).toHaveCount(0);
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^Hello, world!$/ }), "continue runs MAIN to the end").toBeVisible();
  await expect(page.locator(".editor-host .cm-debug-form"), "the mark goes when the stepper does").toHaveCount(0);
  await expect(page.locator(".repl-condition", { hasText: "STEP-FORM-CONDITION" }), "steps stay out of the transcript").toHaveCount(0);

  await replEval(page, '(defun fails () (error "nope"))');
  await expect(page.locator(".presentation", { hasText: /^FAILS$/ })).toBeVisible();
  await replEval(page, "(list (fails))");
  await expect(page.locator(".frame-row.selected .desc"), "the user's own frame opens first").toHaveText("(fails)");
  await page.getByPlaceholder("Evaluate in this frame, or a value to return…").fill("42");
  await page.getByRole("button", { name: "Return value" }).click();
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^\(42\)$/ }), "the frame returned 42 in place of the error").toBeVisible();
  await expect(page.getByTestId("debugger")).toHaveCount(0);

  await replEval(page, '(error "in the repl")');
  await expect(page.getByTestId("debugger")).toContainText("in the repl");
  await replEval(page, '(sb-thread:make-thread (lambda () (error "in a worker")))');
  const threads = page.getByTestId("debugger-threads").locator(".dbg-thread");
  await expect(threads, "both stopped threads are listed").toHaveCount(2);
  await expect(page.getByTestId("debugger-title")).toContainText("in a worker");
  await shots(page, "12-debugger-threads");
  await threads.filter({ hasText: "in the repl" }).click();
  await expect(page.getByTestId("debugger-title"), "switching shows the other thread's error").toContainText("in the repl");
  await threads.filter({ hasText: "in a worker" }).click();
  await abortDebugger(page);
  await expect(page.getByTestId("debugger-threads"), "the list goes once one thread is left").toHaveCount(0);
  await abortDebugger(page);
  await expect(page.getByTestId("debugger")).toHaveCount(0);

  await page.getByTitle(`Interrupt (${shown("⌃C", "Ctrl+C")})`).click();
  await expect(page.getByText("Nothing is running in the REPL"), "an idle REPL is not interrupted").toBeVisible();
  await expect(page.getByTestId("debugger")).toHaveCount(0);
  await replEval(page, "(sleep 30)");
  await page.keyboard.press("Control+c");
  await expect(page.getByTestId("debugger"), "a running one is, and says so plainly").toContainText("Interrupted");
  await expect(page.getByTestId("debugger")).not.toContainText("Emacs");
  await abortDebugger(page);
  await expect(page.getByTestId("debugger")).toHaveCount(0);

  await replEval(page, '(error "outer")');
  await expect(page.getByTestId("debugger")).toContainText("outer");
  await replEval(page, '(error "inner")');
  await expect(page.getByTestId("debugger"), "an error inside the debugger nests a level").toContainText("inner");
  await replEval(page, '(sb-thread:make-thread (lambda () (error "elsewhere")))');
  await expect(page.getByTestId("debugger-threads").locator(".dbg-thread")).toHaveCount(2);
  await page.getByTitle("Close the debugger, returning every stopped thread to its top level").click();
  await expect(page.getByTestId("debugger"), "one click leaves every level of every thread").toHaveCount(0);
  await replEval(page, "(* 111 3)");
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^333$/ }), "the REPL is back at its top level").toBeVisible();

  // SBCL gives up on its error system past ten nested errors, unless each request starts the count again.
  for (let i = 1; i <= 13; i++) {
    await replEval(page, `(error "deep ${i}")`);
    await expect(page.getByTestId("debugger-title")).toHaveText(`deep ${i}`);
  }
  await page.getByTitle("Close the debugger, returning every stopped thread to its top level").click();
  await expect(page.getByTestId("debugger"), "Close works 13 levels down").toHaveCount(0);
  await replEval(page, "(* 111 5)");
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^555$/ }), "and the REPL answers").toBeVisible();
  await page.getByTitle(shown("Clear REPL (⌘K or ⌃L)", "Clear REPL (Ctrl+K)")).click();
  await expect(page.locator(".repl-buffer"), "Clear empties the transcript").not.toContainText("outer");
  await replEval(page, "(* 111 4)");
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^444$/ })).toBeVisible();
  // On Linux, Ctrl+L opens the assistant instead.
  if (MAC) {
    await page.keyboard.press("Control+l");
    await expect(page.locator(".repl-buffer"), "⌃L clears it too, as in a terminal").not.toContainText("444");
  }

  // A program's output is not Lisp: the quote it prints does not color the input and result after it.
  await replEval(page, '(format t "a\\"b~%")');
  await replEval(page, "(+ 1 2)");
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^a"b$/ }).locator("[class*=tok-]"), "output stays plain").toHaveCount(0);
  const sum = page.locator(".repl-buffer .cm-line", { hasText: "CL-USER> (+ 1 2)" });
  await expect(sum.locator(".cm-paren-0").first()).toHaveText("(");
  await expect(sum.locator(".tok-string"), "the input after the output is read as code").toHaveCount(0);
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^3$/ }).locator(".tok-number"), "and so is its result").toHaveText("3");

  // Heads are colored by what the image knows: a new macro reads as syntax, and a function
  // whose name looks like syntax reads as a call.
  await replEval(page, "(defmacro twice-do (&body body) `(progn ,@body ,@body))");
  await replEval(page, "(defun do-sum (a) a)");
  await replEval(page, "(list (twice-do 1) (do-sum 2))");
  const call = page.locator(".repl-buffer .cm-line", { hasText: "CL-USER> (list (twice-do 1) (do-sum 2))" });
  await expect(call.locator(".tok-macro"), "the image says TWICE-DO is a macro").toHaveText("twice-do");
  await expect(call.locator(".tok-function", { hasText: "do-sum" }), "and DO-SUM a function").toBeVisible();

  const clickGutter = async (text: string) => {
    const line = await page.locator(".editor-host .cm-line", { hasText: text }).boundingBox();
    const gutter = await page.locator(".editor-host .cm-breakpoint-gutter").boundingBox();
    await page.mouse.click(gutter!.x + gutter!.width / 2, line!.y + line!.height / 2);
  };
  const hello = page.locator(".repl-buffer .cm-line", { hasText: /^Hello, world!$/ });
  const hellos = await hello.count();
  await clickGutter("(write-line");
  await expect(page.locator(".editor-host .cm-breakpoint.bound"), "the breakpoint binds to MAIN's compiled code").toHaveCount(1);
  await replEval(page, "(zen-demo:main)");
  const stop = page.getByTestId("stepper");
  await expect(stop).toContainText("Breakpoint");
  await expect(stop).toContainText('Before (write-line (greet "world"))');
  await expect(page.locator(".editor-host .cm-debug-form"), "the stop is marked at the breakpoint's form").toHaveText('(write-line (greet "world"))');
  await shots(page, "13-breakpoint");
  await page.keyboard.press("F9");
  await expect(stop).toHaveCount(0);
  await expect(hello, "continuing runs MAIN to the end").toHaveCount(hellos + 1);
  await clickGutter("(write-line");
  await expect(page.locator(".editor-host .cm-breakpoint")).toHaveCount(0);
  await replEval(page, "(zen-demo:main)");
  await expect(hello, "a cleared breakpoint no longer stops").toHaveCount(hellos + 2);
  await expect(page.getByTestId("debugger")).toHaveCount(0);
});

test("a right-click in the editor offers the assistant and Lisp commands", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-menu");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const menu = page.getByRole("menu");

  // A selection: the assistant, then Lisp commands, then Cut and Copy.
  const line = page.locator(".editor-host .cm-line", { hasText: "(format nil" });
  const box = (await line.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 30, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 4, y, { steps: 5 });
  await page.mouse.up();
  await page.mouse.click(box.x + 60, y, { button: "right" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Explain This Code", "Review and Fix This Code", "Ask Assistant About It…", "Evaluate Selection", "Compile Selection", "Inspect Value", "Profile Selection", "Cut", "Copy"]);
  await expect(menu.getByRole("menuitem").first(), "the first item has focus, for the arrow keys").toBeFocused();
  await shots(page, "06-editor-menu");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  const about = page.getByTestId("chat-about");
  await expect(about).toContainText(/About the selection in main\.lisp:\d+/);
  await expect(page.locator(".chat-input textarea"), "ready for the question").toBeFocused();
  await about.getByTitle("Ask without this code").click();
  await expect(about).toHaveCount(0);

  // A symbol: what can be done with it too. Escape closes the menu.
  const symbol = page.locator(".editor-host .cm-line", { hasText: "(defun greet" }).getByText("greet");
  await symbol.click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "Go to Definition" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Explain This Form" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Copy" }), "nothing to copy without a selection").toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // Evaluate from the menu shows the result in place, as ⌘↩ does.
  await symbol.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Evaluate Form" }).click();
  await expect(page.locator(".cm-inline-result")).toHaveText(/GREET/);

  // Review and Fix sends the code to the assistant at once, with where it is.
  await symbol.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Review and Fix This Form" }).click();
  await expect(page.locator(".chat-user").last()).toContainText(/Review the form at main\.lisp:\d+\. Look for bugs/);
  // The assistant's conversation outlives the project; the next test starts its own.
  await page.getByTitle("New conversation").click();
  await expect(page.locator(".chat-user")).toHaveCount(0);
});

test("assistant runs tools in the live image and its code can be inserted", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-chat");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });

  await page.getByTitle(`AI assistant (${shown("⌘L", "Ctrl+L")})`).click();
  await page.getByPlaceholder("Ask Claude…  ⏎ to send").fill("What is six times seven?");
  await page.keyboard.press("Enter");

  const tool = page.locator(".chat-tool");
  await expect(tool).toContainText("eval");
  await expect(tool.locator(".dot.ready")).toBeVisible();
  await tool.locator(".chat-tool-head").click();
  await expect(tool.locator(".chat-tool-body")).toContainText("42");
  await expect(page.locator(".chat-assistant strong")).toHaveText("42");
  await shots(page, "05-assistant");

  await expect(page.locator(".chat-code pre .tok-special"), "the assistant's Lisp is colored as in the editor").toHaveText("defun");
  await expect(page.locator(".chat-code pre .tok-def")).toHaveText("answer");
  await page.locator(".chat-code").getByRole("button", { name: "Insert" }).click();
  await expect(page.locator(".cm-content").first()).toContainText("(defun answer () (* 6 7))");
  await page.locator(".chat-code").getByRole("button", { name: "Eval" }).click();
  await expect(page.locator(".repl-buffer .presentation", { hasText: "ANSWER" })).toBeVisible();

  await page.locator(".chat-scroll").evaluate((e) => (e.scrollTop = e.scrollHeight));
  await page.getByTitle("Assistant settings").click();
  const settings = page.getByTestId("settings");
  await expect(settings.getByRole("combobox", { name: "Assistant" }), "the gear opens the assistant's settings, wherever the chat is scrolled").toHaveValue("claude");
  await expect(settings.locator(".setting-command pre")).toContainText("claude mcp add --transport http zparen");
  await settings.getByRole("button", { name: "Done" }).click();

  const model = page.getByRole("combobox", { name: "Model" });
  await expect(model).toHaveValue("claude:claude-opus-5-5");
  await model.selectOption("openai:gpt-6.1-sol");
  await expect(page.getByRole("heading", { name: "Connect Codex with an API key" }), "Codex with an API key asks for an OpenAI key").toBeVisible();
  await page.getByPlaceholder("sk-…").fill("e2e");
  await page.getByRole("button", { name: "Save key" }).click();
  await page.getByPlaceholder("Ask Codex…  ⏎ to send").fill("And with OpenAI?");
  await page.keyboard.press("Enter");
  await expect(page.locator(".chat-assistant strong").last(), "OpenAI answers in the same conversation, through the same tools").toHaveText("42");
  await expect(page.locator(".chat-assistant").last()).toContainText("OpenAI says");
  await expect(page.locator(".chat-tool .dot.ready")).toHaveCount(2);
  await model.selectOption("claude:claude-sonnet-5-5");
  await expect(page.getByPlaceholder("Ask Claude…  ⏎ to send")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByTestId("settings").getByRole("button", { name: "Assistant" }).click();
  await expect(page.getByRole("combobox", { name: "Assistant" }), "Settings shows the chat's choice").toHaveValue("claude");
  await expect(page.getByRole("combobox", { name: "Sign in with" })).toHaveValue("api");
  await expect(page.getByRole("combobox", { name: "Claude model" })).toHaveValue("claude-sonnet-5-5");
  await page.getByRole("combobox", { name: "Assistant" }).selectOption("codex");
  await expect(page.getByRole("combobox", { name: "Codex model" }), "each pair keeps its own model").toHaveValue("gpt-6.1-sol");
  await expect(page.getByRole("textbox", { name: "OpenAI API key" })).toBeVisible();
  await page.getByRole("combobox", { name: "Assistant" }).selectOption("claude");
  await page.getByRole("combobox", { name: "Claude model" }).selectOption("claude-opus-5-5");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(model, "the chat follows a change made in Settings").toHaveValue("claude:claude-opus-5-5");

  await page.getByTitle("New conversation").click();
  await expect(page.locator(".chat-user")).toHaveCount(0);
  await page.getByTitle("Earlier conversations").click();
  const earlier = page.getByRole("menu", { name: "Earlier conversations" });
  await earlier.getByRole("menuitem", { name: /What is six times seven\?/ }).click();
  await expect(page.locator(".chat-user"), "a saved conversation opens again").toHaveText(["What is six times seven?", "And with OpenAI?"]);
  await expect(page.locator(".chat-assistant strong"), "with its answers").toHaveText(["42", "42"]);
  await expect(page.locator(".chat-tool"), "and its tool calls, from both providers").toContainText(["eval", "eval"]);

  await page.reload();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await page.getByTitle(`AI assistant (${shown("⌘L", "Ctrl+L")})`).click();
  await expect(page.locator(".chat-user").first(), "opening the assistant again restores the latest conversation").toHaveText("What is six times seven?", { timeout: 10_000 });
  await page.getByTitle("Earlier conversations").click();
  const row = earlier.locator(".session", { hasText: "What is six times seven?" });
  await row.hover();
  await row.getByTitle("Delete this conversation").click();
  await expect(row, "and one can be deleted").toHaveCount(0);
});

test("a local model answers through its server's OpenAI-compatible API, with the same tools", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-local");
  await page.getByPlaceholder(shown("/Users/you/projects", "/home/you/projects")).fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await page.getByTitle(`AI assistant (${shown("⌘L", "Ctrl+L")})`).click();
  await page.getByTitle("Assistant settings").click();
  const settings = page.getByTestId("settings");
  await settings.getByRole("combobox", { name: "Assistant" }).selectOption("local");
  await expect(settings.getByRole("combobox", { name: "Sign in with" }), "a local model has no sign-in choice").toHaveCount(0);
  await expect(settings.getByText(/Add the address of a server/)).toBeVisible();

  const address = settings.getByRole("textbox", { name: "Server address" });
  await address.fill("127.0.0.1:1");
  await settings.getByRole("button", { name: "Connect" }).click();
  await expect(settings.getByText(/Could not reach http:\/\/127\.0\.0\.1:1\/v1/), "an address with no server says so").toBeVisible();
  await address.fill("127.0.0.1:7899");
  await settings.getByRole("button", { name: "Connect" }).click();
  await expect(settings.getByText(/Connected\. The server lists 2 models\./)).toBeVisible();
  const picker = settings.getByRole("combobox", { name: "Local model" });
  await expect(picker, "the server's first model is chosen").toHaveValue("llama3.2:3b");
  await picker.selectOption("qwen3:8b");
  await expect(settings.getByRole("textbox", { name: "Local server API key" }), "a key is optional").toHaveAttribute("placeholder", "None");
  await shots(page, "assistant-local-settings");
  await settings.getByRole("button", { name: "Done" }).click();

  const model = page.getByRole("combobox", { name: "Model" });
  await expect(model).toHaveValue("local:qwen3:8b");
  await page.getByPlaceholder("Ask qwen3:8b…  ⏎ to send").fill("What is six times seven?");
  await page.keyboard.press("Enter");
  const tool = page.locator(".chat-tool");
  await expect(tool).toContainText("eval");
  await expect(tool.locator(".dot.ready")).toBeVisible();
  await expect(page.locator(".chat-assistant strong"), "the local model ran the tool in the image and answered").toHaveText("42");
  await expect(page.locator(".chat-assistant")).toContainText("The local model says");
  await shots(page, "assistant-local-chat");
  await expect(page.locator(".chat-error")).toHaveCount(0);

  await model.selectOption("claude:claude-opus-5-5");
  await expect(page.getByPlaceholder("Ask Claude…  ⏎ to send")).toBeVisible();
});

test("Stop ends the assistant's turn, and the Lisp work its tools started", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-stop");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await page.getByTitle(`AI assistant (${shown("⌘L", "Ctrl+L")})`).click();
  const input = page.getByPlaceholder("Ask Claude…  ⏎ to send");
  const stop = page.getByRole("button", { name: "Stop", exact: true });

  await input.fill("Think slowly about this");
  await page.keyboard.press("Enter");
  await page.locator(".chat-assistant").last().getByText("Thought process").click();
  await expect(page.locator(".chat-assistant").last()).toContainText("step 3");
  await stop.click();
  await expect(page.locator(".chat-working")).toHaveCount(0);
  const thought = await page.locator(".chat-assistant").last().innerText();
  await page.waitForTimeout(1000);
  expect(await page.locator(".chat-assistant").last().innerText(), "the thinking stops").toBe(thought);

  await input.fill("Sleep a while");
  await page.keyboard.press("Enter");
  const tool = page.locator(".chat-tool").last();
  await expect(tool).toContainText("(sleep 30)");
  await page.waitForTimeout(1000);
  await stop.click();
  await tool.locator(".chat-tool-head").click();
  await expect(tool.locator(".chat-tool-body"), "the tool call says it was stopped").toContainText("Stopped by the user before it finished.");
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await replEval(page, "(boundp 'cl-user::*unwound*)");
  await expect(page.locator(".repl-buffer"), "the form it was evaluating unwound").toContainText(/\(boundp 'cl-user::\*unwound\*\)\s*T\s*CL-USER>/);

  await input.fill("What is six times seven?");
  await page.keyboard.press("Enter");
  await expect(page.locator(".chat-assistant strong").last(), "the next question is answered").toHaveText("42");
  await expect(page.locator(".chat-error")).toHaveCount(0);
});

test("Claude Code and Codex answer with their own login, in the same conversation and the same image", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-agents");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await page.getByTitle(`AI assistant (${shown("⌘L", "Ctrl+L")})`).click();
  await page.getByTitle("New conversation").click();
  const model = page.getByRole("combobox", { name: "Model" });
  const reply = page.locator(".chat-assistant").last();

  await model.selectOption("claudeCode:default");
  await expect(page.getByRole("heading", { name: /Connect/ }), "a logged-in agent needs no key").toHaveCount(0);
  await page.getByPlaceholder("Ask Claude…  ⏎ to send").fill("What is six times seven?");
  await page.keyboard.press("Enter");
  await expect(reply).toHaveText("Claude Code says 42 (new).");
  const tool = page.locator(".chat-tool").last();
  await expect(tool.locator(".dot.ready"), "the agent's tool call runs in the image").toBeVisible();
  await tool.locator(".chat-tool-head").click();
  await expect(tool.locator(".chat-tool-body")).toContainText("Values:\n42");

  await page.getByPlaceholder("Ask Claude…  ⏎ to send").fill("And again?");
  await page.keyboard.press("Enter");
  await expect(reply, "the next message continues the agent's own conversation").toHaveText("Claude Code says 42 (resumed).");

  await model.selectOption("codex:default");
  await page.getByPlaceholder("Ask Codex…  ⏎ to send").fill("What does Codex say?");
  await page.keyboard.press("Enter");
  await expect(reply, "an agent joining later is told what was said").toHaveText("Codex says 42 (new) and knows the earlier turns.");

  await model.selectOption("claude:claude-opus-5-5");
  await page.getByPlaceholder("Ask Claude…  ⏎ to send").fill("What is six times seven?");
  await page.keyboard.press("Enter");
  await expect(page.locator(".chat-assistant strong").last(), "the API continues the same history").toHaveText("42");
  await expect(page.locator(".chat-error")).toHaveCount(0);

  await model.selectOption("claudeCode:default");
  await page.getByPlaceholder("Ask Claude…  ⏎ to send").fill("Sleep a while");
  await page.keyboard.press("Enter");
  await expect(page.locator(".chat-tool").last()).toContainText("(sleep 30)");
  await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.locator(".chat-working")).toHaveCount(0);
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await replEval(page, "(boundp 'cl-user::*unwound*)");
  await expect(page.locator(".repl-buffer"), "Stop also ends the Lisp work of the agent's tool call").toContainText(/\(boundp 'cl-user::\*unwound\*\)\s*T\s*CL-USER>/);

  await page.keyboard.press("ControlOrMeta+,");
  await page.getByTestId("settings").getByRole("button", { name: "Assistant" }).click();
  await expect(page.getByRole("combobox", { name: "Assistant" })).toHaveValue("claude");
  await expect(page.getByRole("combobox", { name: "Sign in with" })).toHaveValue("login");
  await expect(page.getByTestId("settings")).toContainText("Runs your claude command (Claude Code) with its login. Uses your Claude plan.");
  await page.getByRole("combobox", { name: "Assistant" }).selectOption("codex");
  await expect(page.getByRole("combobox", { name: "Codex model" })).toHaveValue("default");
  await expect(page.getByTestId("settings")).toContainText("Ready. Uses the login of the codex command on this Mac.");
  // The tests after this one expect the API provider.
  await page.getByRole("combobox", { name: "Assistant" }).selectOption("claude");
  await page.getByRole("combobox", { name: "Sign in with" }).selectOption("api");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(model).toHaveValue("claude:claude-opus-5-5");
});

test("vim editing with parinfer, completion, arglists, notes and definitions", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-edit");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await page.locator(".system").first().getByRole("button", { name: "Load" }).click();
  await expect(page.getByText("load zen-edit: done")).toBeVisible({ timeout: 60_000 });

  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".statusbar .mode")).toHaveText("normal");
  await page.keyboard.type("Go");
  await expect(page.locator(".statusbar .mode")).toHaveText("insert");

  await page.keyboard.type("(defun twice (x");
  await expect(page.locator(".editor-host .cm-line").last()).toHaveText("(defun twice (x))");

  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await page.keyboard.type("(mapcar ");
  await expect(page.locator(".statusbar .hint")).toContainText("function list &rest more-lists");
  await expect(page.locator(".statusbar .hint .active")).toHaveText("function");

  await page.keyboard.type("#'1+ (list x x)) (multiple-value-");
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText("multiple-value-call");
  await expect(page.locator(".cm-tooltip-autocomplete li").nth(1)).toBeVisible();
  const selected = page.locator(".cm-tooltip-autocomplete li[aria-selected]");
  const first = await selected.textContent();
  await page.keyboard.press("Control+n");
  await expect(selected).not.toHaveText(first ?? "");
  await page.keyboard.press("Control+p");
  await expect(selected).toHaveText(first ?? "");
  await page.keyboard.type("b");
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText("multiple-value-bind");
  await page.keyboard.press("Escape");
  await shots(page, "06-editing");

  await page.keyboard.press("Escape");
  await page.keyboard.type("o");
  await page.keyboard.type("(defun oops () undefined-thing");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(page.locator(".editor-host .cm-lintRange-warning")).toBeVisible();

  await page.locator(".editor-host .cm-line", { hasText: "(mapcar" }).getByText("mapcar").hover();
  await expect(page.locator(".cm-lisp-doc")).toContainText("Apply FUNCTION to successive");
  await page.mouse.move(5, 5);
  await page.locator(".editor-host .cm-line", { hasText: '(write-line (greet "world"))' }).getByText("greet").hover();
  await expect(page.locator(".cm-lisp-doc")).toContainText("(greet name)");
  await page.mouse.move(5, 5);

  await page.locator(".editor-host .cm-content").click();
  const docBefore = await page.locator(".editor-host .cm-content").innerText();
  await page.keyboard.press("ControlOrMeta+Shift+/");
  await shots(page, "14-shortcuts");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html"), "the theme follows the system into dark mode").toHaveAttribute("data-theme", "dark");
  await shots(page, "14-shortcuts-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByPlaceholder("Filter").fill("slurp");
  await expect(page.locator(".help-body tbody tr")).toHaveCount(2);
  await expect(page.locator(".help-body tbody tr").first(), "structural keys show in Emacs notation too").toContainText("C-)");
  await page.keyboard.press("Escape");
  await expect(page.locator(".help")).toHaveCount(0);
  expect(await page.locator(".editor-host .cm-content").innerText(), "opening help leaves the buffer alone").toBe(docBefore);

  await page.keyboard.press("Escape");
  await page.keyboard.type("Go");
  await page.keyboard.type("(a b) c");
  await expect(page.locator(".editor-host .cm-activeLine"), "keys reach the editor after help closes").toHaveText("(a b) c");
  await page.keyboard.press("Escape");
  await expect(page.locator(".statusbar .mode"), "Escape leaves insert mode").toHaveText("normal");
  await page.keyboard.type("0l");
  await page.keyboard.press("Control+)");
  await expect(page.locator(".editor-host .cm-activeLine")).toHaveText("(a b c)");
  await page.keyboard.type("u");
  await expect(page.locator(".editor-host .cm-activeLine")).toHaveText("(a b) c");
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await page.getByPlaceholder("Type a command…").fill("Structure: Slurp Forward");
  await expect(page.locator(".palette .item.selected")).toContainText("Structure: Slurp Forward");
  await page.keyboard.press("Enter");
  await expect(page.locator(".editor-host .cm-activeLine"), "the palette runs structural edits too").toHaveText("(a b c)");
  await page.keyboard.type("u");
  await expect(page.locator(".editor-host .cm-activeLine"), "and the editor has the keys again").toHaveText("(a b) c");

  await page.keyboard.type("Go");
  await page.keyboard.type("(x (y z))");
  await page.keyboard.press("Escape");
  await page.keyboard.type("0fy");
  // A real Mac sends ⌥R as the composed ® with the R key code.
  await page.evaluate(() =>
    document
      .querySelector(".editor-host .cm-content")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "®", code: "KeyR", keyCode: 82, altKey: true, bubbles: true, cancelable: true })),
  );
  await expect(page.locator(".editor-host .cm-activeLine"), "⌥R raises in normal mode").toHaveText("(x y)");

  await page.keyboard.type("Go");
  await page.keyboard.type("(let ((a 1))");
  await page.keyboard.press("Enter");
  await page.keyboard.type("a");
  await expect.poll(() => activeLineText(page), { message: "let body indents two spaces" }).toBe("  a)");
  await page.keyboard.press("Escape");
  await page.keyboard.type("Go");
  await page.keyboard.type("(when t");
  await page.keyboard.press("Enter");
  await page.keyboard.type("(print 1)");
  await page.keyboard.press("Escape");
  await page.keyboard.type(">>>>");
  await expect.poll(() => activeLineText(page)).toBe("      (print 1))");
  await page.keyboard.press(KEY.reindent);
  await expect.poll(() => activeLineText(page), { message: "reindent pulls the body back under when" }).toBe("  (print 1))");

  await page.keyboard.type("Go");
  await page.keyboard.type("(skip-down-all x y");
  await page.keyboard.press("Escape");
  await page.keyboard.type("0llcie");
  await page.keyboard.type("go");
  await page.keyboard.press("Escape");
  await expect.poll(() => activeLineText(page), { message: "cie changes the whole hyphenated symbol" }).toBe("(go x y)");
  await page.keyboard.type("$hdae");
  await expect.poll(() => activeLineText(page), { message: "dae deletes the symbol and the space before it" }).toBe("(go x)");

  await page.keyboard.type("Go");
  await page.keyboard.type("(defun area (w h) (* w h");
  await page.keyboard.press("Escape");
  await page.keyboard.type("0fw,r");
  const renameBox = page.locator(".cm-rename input");
  await expect(renameBox, ",r opens the rename box on the parameter").toHaveValue("w");
  await renameBox.fill("h");
  await renameBox.press("Enter");
  await expect(page.locator(".cm-rename-error"), "a name already used in the form is refused").toContainText("h is already used");
  await renameBox.fill("width");
  await renameBox.press("Enter");
  await expect(renameBox).toBeHidden();
  await expect.poll(() => activeLineText(page), { message: "the parameter and its use are renamed" }).toBe("(defun area (width h) (* width h))");
  await expect(page.locator(".statusbar .mode")).toHaveText("normal");
  await page.keyboard.type("u");
  await expect.poll(() => activeLineText(page), { message: "one undo takes the rename back" }).toBe("(defun area (w h) (* w h))");
  await page.keyboard.type("0ww,r");
  await expect(renameBox, "a global function opens the box for a rename across the project").toHaveValue("area");
  await renameBox.press("Enter");
  await expect(page.locator(".cm-rename-error"), "AREA was never compiled, so Lisp knows of no definition to rename").toContainText("Lisp has no record of where area is defined");
  await renameBox.press("Escape");
  await expect(renameBox).toBeHidden();

  await page.keyboard.type("Go");
  await page.keyboard.type("(defmacro show (v) `(list ',v ,v");
  await page.keyboard.press("Escape");
  await page.keyboard.type(",e");
  await expect(page.locator(".editor-host .cm-inline-result").last()).toContainText("SHOW");
  await page.keyboard.type("Go");
  await page.keyboard.type("(defun shown (n) (show n");
  await page.keyboard.press("Escape");
  await page.keyboard.type("$hh,r");
  await expect(renameBox).toHaveValue("n");
  await renameBox.fill("k");
  await renameBox.press("Enter");
  await expect(page.locator(".cm-rename-error"), "Lisp sees that SHOW quotes the name, so the output would change").toContainText("expands the renamed code differently");
  await renameBox.press("Enter");
  await expect.poll(() => activeLineText(page), { message: "Return again renames anyway" }).toBe("(defun shown (k) (show k))");

  await page.locator(".editor-host .cm-line", { hasText: "(defun greet (name)" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type(",e");
  await expect(page.locator(".editor-host .cm-inline-result")).toContainText("GREET");

  await page.keyboard.type("gg");
  await page.keyboard.type("/");
  await expect(page.locator(".cm-vim-panel")).toBeVisible();
  await expect(page.locator(".cm-vim-panel").getByText(/regexp/), "no regex-flavour label, as in Vim").toBeHidden();
  await page.keyboard.type("\\v<(greet|main)>");
  await page.keyboard.press("Enter");
  await expect(page.locator(".editor-host .cm-activeLine"), "very magic alternation and word boundaries").toContainText("(defun greet (name)");
  await page.keyboard.type("n");
  await expect(page.locator(".editor-host .cm-activeLine")).toContainText("(defun main ()");
  await expect(page.locator(".editor-host .cm-searchMatch"), "matches stay highlighted, as with hlsearch").toHaveCount(3);
  await shots(page, "09-vim-search");
  await page.keyboard.type("gg/gr\\(ee\\)t\\ze \"");
  await page.keyboard.press("Enter");
  await expect(page.locator(".editor-host .cm-activeLine"), "magic groups and \\ze").toContainText('(greet "world")');
  await page.keyboard.type(":noh");
  await page.keyboard.press("Enter");

  await page.keyboard.type("Go");
  await page.keyboard.type("(list rect rect-shape my-rect-shape 'rect-shape");
  await page.keyboard.press("Escape");
  await page.keyboard.type("0f-*");
  await expect(page.locator(".editor-host .cm-searchMatch"), "* searches for the whole symbol, not rect").toHaveText(["rect-shape", "rect-shape"]);
  await page.keyboard.type(":noh");
  await page.keyboard.press("Enter");
  await page.keyboard.type("0wwwdw");
  await expect.poll(() => activeLineText(page), { message: "w and dw take rect-shape as one word" }).toBe("(list rect my-rect-shape 'rect-shape)");
  await page.keyboard.type("$bde");
  await expect.poll(() => activeLineText(page), { message: "so do b and e" }).toBe("(list rect my-rect-shape ')");
  await page.keyboard.type("dd");

  await page.keyboard.type("Go");
  await page.keyboard.type("(list (+ 1 2) (* 2 3))");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+x");
  await expect(page.getByTestId("chord"), "the pending prefix shows, as in Emacs").toHaveText("C-x-");
  await page.keyboard.press("Control+e");
  await expect(page.locator(".editor-host .cm-inline-result").last(), "C-x C-e on the closing paren").toContainText("(3 6)");
  await page.keyboard.type("F3");
  await page.keyboard.press("Control+x");
  await page.keyboard.press("Control+e");
  await expect(page.locator(".editor-host .cm-inline-result", { hasText: /^⇒ 3$/ }), "C-x C-e evaluates the expression before point").toBeVisible();
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+g");
  await expect(page.getByTestId("chord")).toHaveCount(0);
  await page.keyboard.press("Control+Alt+x");
  await expect(page.locator(".editor-host .cm-inline-result").last(), "C-M-x evaluates the top-level form").toContainText("(3 6)");
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+z");
  await expect(page.getByTestId("repl-input").locator(".cm-content"), "C-c C-z switches to the REPL").toBeFocused();
  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.press("Escape");

  await page.locator(".cm-line", { hasText: '(write-line (greet "world"))' }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("0fg");
  await page.keyboard.type("gd");
  await expect(page.locator(".editor-host .cm-activeLine")).toContainText("(defun greet (name)");
});

test("file tree creates and renames files, guards unsaved work and follows the disk", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-files");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".tab.active")).toHaveText(/main\.lisp/);
  const root = join(parent, "zen-files");
  const tree = page.getByTestId("file-tree");

  await page.getByTitle("New file").click();
  await page.locator(".tree-input").fill("util.lisp");
  await page.keyboard.press("Enter");
  await expect(page.locator(".tab.active")).toHaveText(/util\.lisp/);
  await expect(tree.getByText("util.lisp")).toBeVisible();

  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.type("i(defun helper () 1");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+w");
  await expect(page.getByRole("alertdialog")).toContainText("Save changes to util.lisp?");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".tab", { hasText: "util.lisp" })).toHaveCount(0);
  expect(readFileSync(join(root, "util.lisp"), "utf8")).toContain("(defun helper () 1)");

  // A clean buffer follows the disk; a dirty one asks.
  await expect(page.locator(".tab.active")).toHaveText(/main\.lisp/);
  writeFileSync(join(root, "src/main.lisp"), "(in-package #:zen-files)\n\n(defun changed-elsewhere () t)\n");
  await expect(page.locator(".editor-host .cm-content")).toContainText("changed-elsewhere");
  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.type("Goo(local-edit)");
  await page.keyboard.press("Escape");
  writeFileSync(join(root, "src/main.lisp"), "(in-package #:zen-files)\n\n(defun changed-again () t)\n");
  await expect(page.locator(".conflict-banner")).toContainText("changed on disk");
  await page.getByRole("button", { name: "Reload from disk" }).click();
  await expect(page.locator(".editor-host .cm-content")).toContainText("changed-again");
  await expect(page.locator(".conflict-banner")).toHaveCount(0);

  await tree.getByText("util.lisp").click({ button: "right" });
  await page.getByRole("button", { name: "Rename…" }).click();
  await page.locator(".tree-input").fill("helpers.lisp");
  await page.keyboard.press("Enter");
  await expect(tree.getByText("helpers.lisp")).toBeVisible();
  await expect(tree.getByText("util.lisp")).toHaveCount(0);
  expect(existsSync(join(root, "helpers.lisp"))).toBe(true);
  await shots(page, "07-files");
});

test("a Racket file reads [ ] and #; as Racket does, and Parinfer closes a [ with ]", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-racket");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".tab.active")).toHaveText(/main\.lisp/);
  const root = join(parent, "zen-racket");
  writeFileSync(join(root, "scratch.rkt"), "#lang racket\n(define (f x)\n  (cond [(> x 0) #t]\n        #;(gone x)\n        [else #f]))\n");
  const tree = page.getByTestId("file-tree");
  await expect(tree.locator(".tree-row.lisp", { hasText: "scratch.rkt" }), "a Racket file gets the Lisp icon").toBeVisible();
  await tree.getByText("scratch.rkt").click();
  await expect(page.locator(".tab.active")).toHaveText(/scratch\.rkt/);
  const editor = page.locator(".editor-host .cm-content");
  await expect(editor.locator("[class*='cm-paren-']", { hasText: "[" }).first(), "[ colors as a paren").toBeVisible();
  await expect(editor.locator(".tok-comment", { hasText: "#;(gone x)" }), "#; comments out the whole form").toBeVisible();

  await page.locator(".cm-line", { hasText: "[else #f]))" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("Go(let ([y 1");
  await page.keyboard.press("Escape");
  await expect(page.locator(".cm-line", { hasText: "(let ([y 1" }), "Parinfer closes the [ with ]").toHaveText("(let ([y 1]))");
  await shots(page, "racket-syntax");

  writeFileSync(join(root, "lambda.rkt"), '#lang racket\n(define add (lambda (x) (+ x 1)))\n(define s "lambda") ; lambda\n(define lambda-list 1)\n');
  await tree.getByText("lambda.rkt").click();
  await expect(page.locator(".tab.active")).toHaveText(/lambda\.rkt/);
  const lambdas = editor.locator(".cm-lambda");
  await expect(lambdas, "only the lambda symbol shows as λ, not the string, comment or lambda-list").toHaveCount(1);
  const shown = (el: Element) => [getComputedStyle(el, "::before").content, getComputedStyle(el, "::before").color, el.getBoundingClientRect().width];
  const [glyph, color, width] = await lambdas.first().evaluate(shown);
  const charWidth = await editor.locator(".cm-line").nth(1).locator("text=add").evaluate((el) => el.getBoundingClientRect().width / 3);
  expect(glyph).toBe('"λ"');
  expect(Math.abs(width - charWidth), "λ takes one column in place of six").toBeLessThan(1.5);
  await page.keyboard.press("Escape");
  await page.keyboard.type("ggj14|");
  await expect(lambdas, "the lambda at the cursor shows as typed").toHaveCount(0);
  await expect(editor.locator(".cm-line").nth(1)).toHaveText("(define add (lambda (x) (+ x 1)))");
  expect(await editor.locator(".cm-line").nth(1).getByText("lambda", { exact: true }).last().evaluate((el) => getComputedStyle(el).color), "λ has the color lambda has").toBe(color);
  await page.keyboard.type("j");
  await expect(lambdas).toHaveCount(1);

  await page.keyboard.press("ControlOrMeta+,");
  const lambdaSwitch = page.getByTestId("settings").getByRole("switch", { name: "Show lambda as λ" });
  await lambdaSwitch.uncheck();
  await expect(lambdas, "the setting turns λ off at once").toHaveCount(0);
  await lambdaSwitch.check();
  await expect(lambdas).toHaveCount(1);
});

test("search, replace, outline, back and forward, and the problems panel", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-nav");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const root = join(parent, "zen-nav");
  const activeLine = page.locator(".editor-host .cm-activeLine");

  await page.keyboard.press("ControlOrMeta+Shift+F");
  await page.getByPlaceholder("Search project").fill("greet");
  const results = page.getByTestId("search-results");
  await expect(page.locator(".search-summary")).toContainText("results in");
  await results.locator(".search-line", { hasText: '(write-line (greet "world"))' }).click();
  await expect(activeLine).toContainText('(write-line (greet "world"))');

  await page.keyboard.press(KEY.back);
  await expect(activeLine).toContainText("(in-package #:zen-nav)");
  await page.keyboard.press(KEY.forward);
  await expect(activeLine).toContainText('(write-line (greet "world"))');

  await page.keyboard.press("ControlOrMeta+Shift+O");
  await expect(page.locator(".palette .item")).toHaveCount(2);
  await page.getByPlaceholder("Go to definition in file…").fill("greet");
  await page.keyboard.press("Enter");
  await expect(activeLine).toContainText("(defun greet (name)");

  await page.getByTitle("Toggle replace").click();
  await page.getByPlaceholder("Search project").fill('"world"');
  await page.getByPlaceholder("Replace").fill('"Lisp"');
  await page.getByRole("button", { name: "All" }).click();
  await expect(page.locator(".editor-host .cm-content")).toContainText('(greet "Lisp")');
  expect(readFileSync(join(root, "src/main.lisp"), "utf8")).toContain('(greet "Lisp")');

  writeFileSync(join(root, "src/oops.lisp"), "(in-package #:zen-nav)\n\n(defun oops () undefined-thing)\n");
  await page.getByRole("button", { name: "Files" }).click();
  await page.getByTestId("file-tree").getByText("src").click();
  await page.getByTestId("file-tree").getByText("oops.lisp").click();
  await page.locator(".system").first().getByRole("button", { name: "Load" }).click();
  await expect(page.getByText("load zen-nav: done")).toBeVisible({ timeout: 60_000 });
  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.press(KEY.compileFile);
  const problems = page.getByTestId("problems");
  await expect(problems).toContainText("undefined variable");
  expect(existsSync(join(root, "src/oops.fasl")), "compiling a file leaves no fasl beside it").toBe(false);
  expect(
    execFileSync("find", [MAC ? join(homedir(), "Library/Caches/ZParen/fasl") : join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "zparen/fasl"), "-path", `*${realpathSync(root)}/src/oops.fasl`]).toString(),
    "it goes where ASDF looks for it",
  ).toContain("oops.fasl");
  await page.keyboard.press(KEY.back);
  await problems.locator(".problem").first().click();
  await expect(activeLine).toContainText("undefined-thing");
  await shots(page, "08-navigation");
  const marks = page.locator(".editor-host .cm-lintRange");
  await expect(marks.first()).toBeVisible();
  await page.getByTitle("Clear Problems").click();
  await expect(page.locator(".bottom-body"), "the trash clears the Problems tab").toContainText("No compiler notes");
  await expect(page.locator(".panel-tab", { hasText: "Problems" }).locator(".count-badge")).toHaveCount(0);
  await expect(marks, "and the marks in the editor").toHaveCount(0);
  await expect(page.getByTitle("Clear Problems")).toBeDisabled();
  await page.locator(".panel-tab", { hasText: "Output" }).click();
  await expect(page.getByTestId("output")).toContainText("load zen-nav");
  await page.getByTitle("Clear Output").click();
  await expect(page.getByTestId("output"), "on Output it clears finished builds").toHaveText("Builds and dependency installs stream here.");
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await expect(page.getByTitle(shown("Clear REPL (⌘K or ⌃L)", "Clear REPL (Ctrl+K)"))).toBeEnabled();
});

test("trace calls, step through macros, disassemble and profile", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-tools");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await page.locator(".system").first().getByRole("button", { name: "Load" }).click();
  await expect(page.getByText("load zen-tools: done")).toBeVisible({ timeout: 60_000 });
  const editor = page.locator(".editor-host");

  await editor.locator(".cm-line", { hasText: '(write-line (greet "world"))' }).getByText("greet").click();
  await page.keyboard.press(KEY.trace);
  await expect(editor.locator(".cm-inline-result")).toHaveText("⇒ tracing GREET");
  const trace = page.getByTestId("trace");
  await expect(trace.locator(".chip")).toHaveText("GREET");
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await replEval(page, "(zen-tools:main)");
  await page.locator(".panel-tab", { hasText: "Trace" }).click();
  await expect(trace.locator(".trace-call")).toHaveText('GREET("world")⇒"Hello, world!"');
  await shots(page, "15-trace");
  await trace.locator(".trace-call .value", { hasText: '"world"' }).click();
  await expect(page.getByTestId("inspector-title")).toContainText("SIMPLE-ARRAY CHARACTER (5)");
  await page.getByTitle("Clear Trace").click();
  await expect(trace.locator(".trace-call"), "the trash clears recorded calls").toHaveCount(0);
  await expect(trace.locator(".chip"), "and keeps what is traced").toHaveText("GREET");
  await trace.getByTitle("Stop tracing GREET").click();
  await expect(trace).toContainText("Nothing traced");

  await page.keyboard.press("Escape");
  await editor.locator(".cm-line", { hasText: "(defun main ()" }).getByText("defun").click();
  await page.keyboard.press("ControlOrMeta+Shift+M");
  const step = editor.locator(".cm-macrostep");
  await expect(step.locator(".cm-macrostep-body")).toContainText("SB-IMPL::%DEFUN");
  const before = await step.locator(".cm-macrostep-body").innerText();
  await step.locator(".cm-macro", { hasText: "NAMED-LAMBDA" }).click();
  await expect(step.getByRole("button", { name: "Step back" })).toBeEnabled();
  expect(await step.locator(".cm-macrostep-body").innerText(), "the inner macro expanded in place").not.toBe(before);
  await shots(page, "16-macrostep");
  await step.getByRole("button", { name: "Step back" }).click();
  expect(await step.locator(".cm-macrostep-body").innerText()).toBe(before);

  await page.keyboard.press("Escape");
  await editor.locator(".cm-line", { hasText: "(defun greet (name)" }).getByText("greet").click();
  await page.keyboard.type(",d");
  await expect(editor.locator(".cm-inline-code")).toContainText("disassembly for ZEN-TOOLS:GREET");

  await page.keyboard.press("Escape");
  await page.keyboard.type("Go");
  await page.keyboard.type('(loop repeat 300000 sum (length (greet "x")))');
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+Alt+p");
  const profile = page.getByTestId("profile");
  await expect(profile.locator(".summary")).toContainText("samples", { timeout: 30_000 });
  await expect(profile.locator(".summary")).toContainText("⇒ 2700000");
  const greetRow = profile.locator(".profile-table tbody tr", { hasText: /%ZEN-TOOLS:GREET$/ });
  await expect(greetRow).toHaveCount(1);
  await greetRow.click();
  await expect(profile.locator(".profile-detail")).toContainText("Calls");
  await shots(page, "17-profile");
  await page.getByTitle("Clear Profile").click();
  await expect(profile, "the trash clears the profile").toContainText("No profile yet");
  await expect(profile.locator(".profile-table")).toHaveCount(0);
});

test("test results as a tree, jump to a test, rerun what failed", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-test");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const root = join(parent, "zen-test");
  const asd = readFileSync(join(root, "zen-test.asd"), "utf8")
    .replace(':depends-on ("zen-test")', ':depends-on ("zen-test" "fiveam")')
    .replace("(symbol-call :zen-test/tests :run)", '(symbol-call :fiveam :run! (find-symbol "ALL" "ZEN-TEST/TESTS"))');
  writeFileSync(join(root, "zen-test.asd"), asd);
  writeFileSync(
    join(root, "tests/main.lisp"),
    `(defpackage #:zen-test/tests
  (:use #:cl #:fiveam))

(in-package #:zen-test/tests)

(def-suite all)
(in-suite all)

(test greets
  (is (string= "Hello, Lisp!" (zen-test:greet "Lisp"))))

(test greets-plainly
  (is (string= "Hello, Lisp" (zen-test:greet "Lisp"))))
`,
  );

  // ⌘U tests the first system listed, so the list must be read first.
  await expect(page.locator(".system").first()).toBeVisible();
  await page.keyboard.press(KEY.test);
  const tests = page.getByTestId("tests");
  await expect(tests.locator(".summary")).toContainText("1 passed1 failed", { timeout: 60_000 });
  await expect(page.locator(".panel-tab", { hasText: "Tests" }).locator(".count-badge")).toHaveText("1");
  await expect(tests.locator(".test-row.suite .name")).toHaveText("ALL");
  await expect(tests.locator(".test-check.failed code")).toHaveText('(STRING= "Hello, Lisp" (ZEN-TEST:GREET "Lisp"))');
  await shots(page, "18-tests");

  await tests.getByRole("button", { name: "GREETS-PLAINLY" }).click();
  await expect(page.locator(".tab.active")).toHaveText(/main\.lisp/);
  await expect(page.locator(".editor-host .cm-activeLine")).toContainText("(test greets-plainly");

  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await replEval(page, '(defun zen-test::greet (name) (format nil "Hello, ~a" name))');
  await page.locator(".panel-tab", { hasText: "Tests" }).click();
  await tests.getByRole("button", { name: "Rerun failed" }).click();
  await expect(tests.locator(".summary")).toContainText("1 passed");
  await expect(tests.locator(".summary")).not.toContainText("failed");
  await expect(tests.locator(".test-row .name")).toHaveText(["ALL", "GREETS-PLAINLY"]);
  await page.getByTitle("Clear Test Results").click();
  await expect(tests, "the trash clears the results").toContainText("No test run yet");
  await expect(tests.locator(".test-row")).toHaveCount(0);
});

test("history search, a second REPL while the first is busy, and a long transcript", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-repl");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const repl = page.locator(".repl-buffer");

  await replEval(page, "(defun zz-sq (x) (* x x))");
  await replEval(page, "(zz-sq 7)");
  await expect(repl.locator(".presentation", { hasText: /^49$/ })).toHaveCount(1);
  await page.keyboard.press("Control+r");
  const search = page.getByTestId("history-search");
  await page.keyboard.type("sq 7");
  await expect(search.locator("li")).toHaveText(["(zz-sq 7)"]);
  await shots(page, "19-history-search");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(search).toHaveCount(0);
  await expect(repl.locator(".presentation", { hasText: /^49$/ }), "the found input ran").toHaveCount(2);

  await replEval(page, "(progn (sleep 4) :slept)");
  await page.getByTitle("New REPL, in a thread of its own").click();
  await expect(page.locator(".repl-tab.active")).toHaveText("REPL 2");
  await replEval(page, "(list (zz-sq 6) (sb-thread:thread-name sb-thread:*current-thread*))");
  await expect(repl, "the second REPL answers while the first sleeps").toContainText('(36 "mrepl thread")', { timeout: 3000 });
  await replEval(page, "(read-line)");
  await page.keyboard.type("typed here");
  await page.keyboard.press("Enter");
  await expect(repl).toContainText('"typed here"');
  await shots(page, "20-second-repl");
  await page.locator(".repl-tab", { hasText: "Main" }).click();
  await expect(repl).toContainText(":SLEPT", { timeout: 10_000 });
  await page.getByTitle("Close REPL 2 and end its thread").click();
  await expect(page.locator(".repl-tabs")).toHaveCount(0);

  const started = Date.now();
  await replEval(page, '(dotimes (i 420000) (write-line "0123456789"))');
  await expect(repl.locator(".presentation", { hasText: /^NIL$/ })).toBeVisible({ timeout: 90_000 });
  const doc = await page.evaluate(() => {
    const d = (window as unknown as { zenRepl: { state: { doc: { length: number; sliceString(a: number, b: number): string } } } }).zenRepl.state.doc;
    return { length: d.length, head: d.sliceString(0, 51) };
  });
  console.log(`4.6 MB of output shown in ${Date.now() - started} ms; the buffer keeps ${doc.length} characters`);
  expect(doc.length, "old output is dropped").toBeLessThan(4_200_000);
  expect(doc.head).toBe("; Earlier output was dropped to keep the REPL fast.");
  await replEval(page, "(zz-sq 3)");
  await expect(repl.locator(".presentation", { hasText: /^9$/ }), "the REPL still answers").toBeVisible();
});

test("Vim keys in the REPL: insert mode at the prompt, normal mode to run, recall and move", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-vim-repl");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const repl = page.locator(".repl-buffer");
  const normal = repl.locator(".cm-scroller.cm-vimMode");

  await replEval(page, "(+ 1 2)");
  await expect(repl.locator(".presentation", { hasText: /^3$/ }), "the REPL starts in insert mode, so typing works as before").toBeVisible();
  await expect(normal).toHaveCount(0);

  await page.keyboard.type("(* 6 7");
  await page.keyboard.press("Escape");
  await expect(normal, "Escape goes to normal mode").toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(repl.locator(".presentation", { hasText: /^42$/ }), "Enter in normal mode runs the input").toBeVisible();
  await expect(normal, "and the next prompt is in insert mode").toHaveCount(0);

  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => replInputText(page), { message: "Up in normal mode recalls the last input" }).toBe("(* 6 7)");
  await page.keyboard.type("dd");
  await expect.poll(() => replInputText(page), { message: "dd clears the input" }).toBe("");
  await expect(repl.locator(".cm-line").last(), "but not the prompt").toHaveText("CL-USER>");

  await page.keyboard.type("kk$");
  await page.keyboard.press("Enter");
  await expect.poll(() => replInputText(page), { message: "k moves into the transcript, where Enter copies an earlier input down" }).toBe("(* 6 7)");
  await expect(normal, "ready to edit in insert mode").toHaveCount(0);

  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+r");
  await expect(page.getByTestId("history-search"), "⌃R in normal mode searches history, not Vim's redo").toBeVisible();
  await page.keyboard.type("(+ 1");
  await page.keyboard.press("Enter");
  await expect.poll(() => replInputText(page)).toBe("(+ 1 2)");
  await expect(normal, "a found input is ready to edit in insert mode").toHaveCount(0);
});

test("the debugger says what went wrong, offers the ways on, and shows the user's frames first", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-dbg");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const main = join(parent, "zen-dbg/src/main.lisp");
  writeFileSync(main, `${readFileSync(main, "utf8")}\n(defun add-one (n)\n  (+ n 1))\n`);
  await page.locator(".system").first().getByRole("button", { name: "Load" }).click();
  await expect(page.getByText("load zen-dbg: done")).toBeVisible({ timeout: 60_000 });
  const dbg = page.getByTestId("debugger");
  const title = page.getByTestId("debugger-title");
  const actions = page.getByTestId("debugger-actions");
  const repl = page.locator(".repl-buffer");

  // A name in another package: the suggestion calls the right function.
  await replEval(page, '(greet "you")');
  await expect(title).toHaveText("greet is not defined as a function");
  await expect(title.locator("code")).toHaveText("greet");
  await shots(page, "40-debugger-undefined");
  await dbg.locator(".dbg-chip", { hasText: /zen-dbg::?greet/ }).click();
  await expect(repl.locator(".presentation", { hasText: '"Hello, you!"' }), "Did you mean calls the suggested function instead").toBeVisible();
  await expect(dbg).toHaveCount(0);

  // A restart that takes a value asks for it in the panel.
  await replEval(page, "(+ no-such-thing 1)");
  await expect(title).toHaveText("no-such-thing has no value");
  await expect(actions.getByRole("button", { name: /Abort/ }), "Abort comes first").toBeVisible();
  await expect(actions.locator("details.dbg-more"), "Swank's own restarts wait under More").toHaveCount(1);
  await actions.getByRole("button", { name: /Use a value instead/ }).click();
  const ask = page.getByTestId("debugger-ask");
  await ask.locator("input").fill("(");
  await ask.getByRole("button", { name: "Use" }).click();
  await expect(ask.locator(".dbg-ask-error"), "a form that does not read is reported, and the debugger stays").toContainText("Error");
  await ask.locator("input").fill("41");
  await ask.getByRole("button", { name: "Use" }).click();
  await expect(repl.locator(".presentation", { hasText: /^42$/ })).toBeVisible();
  await expect(dbg).toHaveCount(0);

  // An error in the project's code: the user's frame opens first, its values show beside its code.
  await replEval(page, '(zen-dbg::add-one "5")');
  await expect(title).toHaveText('Expected a number, but got the string "5"');
  await expect(dbg.locator(".dbg-detail")).toHaveText("The error is in add-one.");
  const selected = dbg.locator(".frame-row.selected");
  await expect(selected.locator(".desc"), "the user's frame opens first").toHaveText('(add-one "5")');
  const line = readFileSync(main, "utf8").split("\n").findIndex((l) => l.includes("(+ n 1)")) + 1;
  await expect(selected.locator(".where")).toHaveText(`src/main.lisp:${line}`);
  await expect(dbg.locator(".frame-fold").first(), "SBCL's frames fold").toContainText("SBCL and Swank frame");
  await expect(page.getByTestId("frame-detail").locator(".locals-head").first()).toHaveText("Arguments");
  await expect(page.getByTestId("frame-detail").locator(".local .name")).toHaveText(["n"]);
  await expect(page.locator(".editor-host .cm-debug-value"), "the argument's value shows beside its name in the code").toHaveText('"5"');
  await expect(page.locator(".editor-host .cm-debug-form")).toHaveText("(+ n 1)");
  await shots(page, "41-debugger-frame");

  await page.getByPlaceholder("Evaluate in this frame, or a value to return…").fill("no-such-local");
  await page.getByPlaceholder("Evaluate in this frame, or a value to return…").press("Enter");
  await expect(page.getByTestId("frame-detail").locator(".frame-eval.out"), "an unknown name is an answer, not another debugger").toHaveText("no-such-local is not a variable in this frame");
  await expect(page.getByTestId("debugger-levels")).toHaveCount(0);

  // An error at the REPL while debugging opens a level, which says so and leads back.
  await replEval(page, '(error "inner")');
  await expect(page.getByTestId("debugger-levels")).toContainText("while the debugger was open");
  await page.getByTestId("debugger-levels").getByRole("button", { name: "Back to the earlier error" }).click();
  await expect(page.getByTestId("debugger-levels")).toHaveCount(0);
  await expect(title).toHaveText('Expected a number, but got the string "5"');

  // Help, SBCL's own view, and the assistant.
  await dbg.getByRole("button", { name: "How the debugger works" }).click();
  await expect(page.getByTestId("debugger-help")).toContainText("Restarts are the ways to go on");
  await page.getByTestId("debugger-help").getByRole("button", { name: "Close" }).click();
  await dbg.getByRole("button", { name: "Show everything" }).click();
  await expect(dbg.locator(".dbg-head .cond"), "SBCL's whole condition text").toContainText("The value");
  await expect(dbg.locator(".restarts .restart").first()).toBeVisible();
  await dbg.getByRole("button", { name: "Show less" }).click();
  await expect(title).toBeVisible();
  await dbg.getByRole("button", { name: "Explain" }).click();
  await expect(page.locator(".chat-scroll"), "Explain asks the assistant").toContainText("Explain this Lisp error");

  // Fix the function, and the debugger offers to run the new definition from the stopped call.
  await replEval(page, "(defun zen-dbg::add-one (n) (+ (parse-integer n) 1))");
  const stale = page.getByTestId("debugger-stale");
  await expect(stale).toContainText("You changed add-one");
  await expect(dbg.locator(".frame-row.selected .tag")).toHaveText("changed");
  await shots(page, "42-debugger-changed");
  await stale.getByRole("button", { name: /Restart frame/ }).click();
  await expect(repl.locator(".presentation", { hasText: /^6$/ }), "the stopped call ran the new definition").toBeVisible();
  await expect(dbg).toHaveCount(0);

  // A function that does not exist yet: Define writes a stub to fill in.
  await replEval(page, '(zen-dbg::shout "a")');
  await dbg.getByRole("button", { name: /Define/ }).click();
  await expect.poll(() => replInputText(page), { message: "with no file to put it in, the stub goes in the REPL's input" }).toBe("(defun zen-dbg::shout ()\n  nil)");
  await abortDebugger(page);
  await expect(dbg).toHaveCount(0);
});

test("documentation that follows the cursor, HyperSpec pages, and apropos", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-docs");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await page.locator(".system").first().getByRole("button", { name: "Load" }).click();
  await expect(page.getByText("load zen-docs: done")).toBeVisible({ timeout: 60_000 });
  const editor = page.locator(".editor-host");
  const docs = page.getByTestId("docs");

  await editor.locator(".cm-line", { hasText: "(format nil" }).getByText("format").click();
  await page.keyboard.press("ControlOrMeta+Shift+D");
  await expect(docs.getByTestId("docs-symbol")).toHaveText("format");
  await expect(docs.locator(".docs-arglist")).toContainText("control-string");
  const spec = page.frameLocator("[data-testid=hyperspec]");
  await expect(spec.locator("a[name=format]")).toContainText("FORMAT");
  expect(await spec.locator("body").evaluate((b) => getComputedStyle(b).fontFamily), "the spec takes ZParen's look, not its own").toMatch(/apple-system|BlinkMacSystemFont/);
  await expect(spec.locator("h1").first(), "and drops the LispWorks picture bar").toBeHidden();
  await shots(page, "21-docs-hyperspec");
  await spec.getByRole("link", { name: "WRITE-LINE" }).click();
  await expect(spec.locator("h1"), "HyperSpec links work inside the panel").toHaveText("WRITE-LINE");

  await editor.locator(".cm-line", { hasText: "(write-line" }).getByText("write-line").click();
  await expect(docs.getByTestId("docs-symbol"), "the panel follows the cursor").toHaveText("write-line");

  await docs.getByPlaceholder("Search symbols in every package").fill("greet");
  await docs.getByTestId("apropos").locator("li", { hasText: "zen-docs:greet" }).click();
  await expect(docs.getByTestId("docs-symbol")).toHaveText("zen-docs:greet");
  await expect(docs.locator(".docs-arglist")).toContainText("(greet name)");
  await expect(docs.locator("[data-testid=hyperspec]"), "only Common Lisp symbols have HyperSpec pages").toHaveCount(0);
  await docs.getByTitle("Back").click();
  await expect(docs.getByTestId("docs-symbol")).toHaveText("write-line");

  await page.keyboard.press("ControlOrMeta+Shift+P");
  await page.getByPlaceholder("Type a command…").fill("Getting Started");
  await page.keyboard.press("Enter");
  const tour = page.getByTestId("tour");
  await expect(tour.locator("li.done .tour-title")).toHaveText(["Open or create a project", "Look something up"]);
  await expect(tour.locator("li.next .tour-title")).toHaveText("Evaluate a form");
  await editor.locator(".cm-line", { hasText: "(write-line" }).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(tour.locator("li.next .tour-title"), "steps check off as they are done").toHaveText("Use the REPL");
  await shots(page, "22-getting-started");
  await tour.getByTitle("Close the list").click();
  await expect(tour).toHaveCount(0);
});

test("add and remove a dependency from the systems list", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-deps");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const asd = join(parent, "zen-deps", "zen-deps.asd");
  const system = page.locator(".system", { has: page.locator(".name", { hasText: /^zen-deps$/ }) });

  await system.getByTitle("Add a dependency to zen-deps").click();
  await page.getByRole("dialog", { name: "Add a dependency to zen-deps" }).getByRole("textbox").fill("split-seq");
  const results = page.getByTestId("dependency-results");
  await expect(results.locator(".item").first()).toContainText("split-sequence");
  await shots(page, "23-add-dependency");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("output")).toContainText("fetch split-sequence · finished", { timeout: 60_000 });
  expect(readFileSync(asd, "utf8")).toContain(':depends-on ("split-sequence")');
  await expect(system.locator(".dep", { hasText: "split-sequence" })).toBeVisible();

  await system.locator(".dep", { hasText: "split-sequence" }).hover();
  await system.getByTitle("Remove split-sequence from zen-deps's dependencies").click();
  await expect(system.locator(".dep", { hasText: "split-sequence" })).toHaveCount(0);
  expect(readFileSync(asd, "utf8")).toContain(":depends-on ()");
});

test("settings change the editor at once and Lisp when it restarts", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-set");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const settings = page.getByTestId("settings");

  await page.keyboard.press("ControlOrMeta+,");
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await settings.getByRole("button", { name: "Larger" }).click();
  await expect(settings).toContainText("14 pt");
  await settings.getByRole("button", { name: "Match System" }).click();

  const fontOf = (selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).fontFamily);
  await settings.getByRole("combobox", { name: "Editor font" }).selectOption("Courier New");
  expect(await fontOf(".editor-host .cm-content"), "the editor takes the font at once").toMatch(/^"?Courier New/);
  expect(await fontOf("[data-testid=editor-font-sample]")).toMatch(/^"?Courier New/);
  await settings.getByRole("combobox", { name: "Interface font" }).selectOption("Other…");
  await settings.getByRole("textbox", { name: "Interface font name" }).fill("Avenir Next");
  await page.keyboard.press("Enter");
  expect(await fontOf("body"), "a typed family applies to the interface").toMatch(/^"?Avenir Next/);
  await settings.getByRole("textbox", { name: "Interface font name" }).fill("No Such Font");
  await page.keyboard.press("Enter");
  await expect(settings).toContainText("This Mac has no font named No Such Font");
  await shots(page, "23-settings-fonts");
  await settings.getByRole("button", { name: "Done" }).click();
  await page.locator(".editor-host .cm-line", { hasText: "(defun greet" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("$");
  const gap = () =>
    page.evaluate(() => {
      const line = document.querySelector(".editor-host .cm-activeLine")!;
      const range = document.createRange();
      range.selectNodeContents(line);
      const cursor = document.querySelector(".editor-host .cm-fat-cursor")!.getBoundingClientRect();
      return Math.abs(cursor.right - range.getBoundingClientRect().right);
    });
  await expect.poll(gap, { message: "the cursor sits on the last character in the new font's widths" }).toBeLessThan(2);
  await page.keyboard.press("ControlOrMeta+,");
  await settings.getByRole("combobox", { name: "Editor font" }).selectOption("");
  await settings.getByRole("combobox", { name: "Interface font" }).selectOption("");
  expect(await fontOf("body")).toMatch(/-apple-system/);

  await settings.getByRole("button", { name: "Lisp", exact: true }).click();
  await expect(settings).toContainText("Using /");
  await shots(page, "24-settings-lisp");
  await settings.getByRole("switch", { name: "Compile for debugging" }).uncheck();
  await settings.getByRole("button", { name: "Restart Lisp" }).click();
  await settings.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await replEval(page, "(list :debug (cdr (assoc 'debug (sb-ext:restrict-compiler-policy))))");
  // Highlighting splits a result of several tokens across elements, so read the buffer's text.
  await expect(page.locator(".repl-buffer"), "development code is no longer forced to debug 3").toContainText("(:DEBUG NIL)");

  await page.keyboard.press("ControlOrMeta+,");
  await settings.getByRole("button", { name: "Lisp", exact: true }).click();
  await settings.getByRole("switch", { name: "Compile for debugging" }).check();
  await settings.getByRole("button", { name: "Restart Lisp" }).click();
  await settings.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await replEval(page, "(list :debug (cdr (assoc 'debug (sb-ext:restrict-compiler-policy))))");
  await expect(page.locator(".repl-buffer")).toContainText("(:DEBUG 3)");

  await replEval(page, '(progn (format sb-sys:*stderr* "going down~%") (finish-output sb-sys:*stderr*) (sb-ext:exit :code 7 :abort t))');
  const banner = page.getByTestId("session-banner");
  await expect(banner.locator(".session-banner-why")).toHaveText("Exit code 7.");
  await banner.getByRole("button", { name: "Show output" }).click();
  await expect(banner.locator(".session-banner-output")).toContainText("going down");
  await shots(page, "25-lisp-stopped");
  await banner.getByRole("button", { name: "Restart Lisp" }).click();
  await expect(banner).toHaveCount(0);
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
});

test("split the editor, edit one file in two panes, and drag tabs between them", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-split");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".tab.active")).toHaveText(/main\.lisp/);
  const left = page.getByTestId("pane-0");
  const right = page.getByTestId("pane-1");

  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.press("ControlOrMeta+\\");
  await expect(right.locator(".tab.active")).toHaveText(/main\.lisp/);
  await right.locator(".cm-content").click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("Go");
  await page.keyboard.type("(defun shared ()");
  await page.keyboard.press("Escape");
  await expect(left.locator(".cm-content"), "an edit in one pane shows in the other").toContainText("(defun shared ())");

  await page.getByTestId("file-tree").getByText("src").click();
  await page.getByTestId("file-tree").getByText("package.lisp").click();
  await expect(right.locator(".tab")).toHaveText([/main\.lisp/, /package\.lisp/]);
  await expect(left.locator(".tab")).toHaveText([/main\.lisp/]);
  await shots(page, "26-split-panes");

  await right.locator(".tab", { hasText: "package.lisp" }).dragTo(left.locator(".tab", { hasText: "main.lisp" }));
  await expect(left.locator(".tab"), "the tab moved before the one it was dropped on").toHaveText([/package\.lisp/, /main\.lisp/]);
  await expect(right.locator(".tab")).toHaveText([/main\.lisp/]);

  await right.locator(".tab", { hasText: "main.lisp" }).locator(".close").click();
  await expect(right, "closing a pane's last file closes the pane").toHaveCount(0);
  await expect(left.locator(".tab")).toHaveText([/package\.lisp/, /main\.lisp/]);
});

test("git change markers, the inline diff with revert, and status in the file tree", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-git");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".tab.active")).toHaveText(/main\.lisp/);
  const root = join(parent, "zen-git");
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "first");
  // Commits happen outside ZParen; coming back to the window looks again.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const editor = page.locator(".editor-host");

  await editor.locator(".cm-line", { hasText: '(format nil "Hello, ~a!" name)' }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("A");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(' "again"))');
  await page.keyboard.press("Escape");
  await page.keyboard.type("Go");
  await page.keyboard.type("(defun extra ()");
  await page.keyboard.press("Escape");
  await expect(editor.locator(".cm-git-changed")).toHaveCount(1);
  await expect(editor.locator(".cm-git-added")).toHaveCount(1);

  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("file-tree").locator(".tree-row", { hasText: "src" }).locator(".git-mark")).toHaveText("•");
  await page.getByTestId("file-tree").getByText("src").click();
  await expect(page.getByTestId("file-tree").locator(".tree-row", { hasText: "main.lisp" }).locator(".git-mark")).toHaveText("M");

  await editor.locator(".cm-git-changed").click();
  await expect(editor.locator(".cm-deletedChunk").first(), "the committed line shows above its change").toContainText('(format nil "Hello, ~a!" name))');
  await shots(page, "27-git-diff");
  await editor.locator(".cm-git-revert").first().click();
  await expect(editor.locator(".cm-content")).toContainText('(format nil "Hello, ~a!" name))');
  await expect(editor.locator(".cm-content")).not.toContainText('"again"');
});

// Last, since it points Lisp at a missing sbcl for a while.
test("without SBCL the first screen says how to get it", async ({ page }) => {
  await fresh(page);
  const sbcl = execFileSync("/bin/sh", ["-c", "command -v sbcl"]).toString().trim();
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByTestId("settings");
  await settings.getByRole("button", { name: "Lisp", exact: true }).click();
  const path = settings.getByPlaceholder("Find it on PATH and in Homebrew");
  await path.fill("/nonexistent/sbcl");
  await path.blur();
  await expect(settings).toContainText("No sbcl found.");
  await settings.getByRole("button", { name: "Done" }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));

  const card = page.getByTestId("need-sbcl");
  await expect(card).toContainText("ZParen needs SBCL");
  await expect(card.getByRole("button", { name: "Install with Homebrew" })).toBeVisible();
  await shots(page, "28-need-sbcl");
  page.once("dialog", (d) => d.accept(sbcl));
  await card.getByRole("button", { name: "Choose sbcl…" }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByText("A live Common Lisp workbench on SBCL.")).toBeVisible();

  await page.keyboard.press("ControlOrMeta+,");
  await settings.getByRole("button", { name: "Lisp", exact: true }).click();
  await expect(settings).toContainText(`Using ${sbcl}.`);
  await path.fill("");
  await path.blur();
  await expect(settings).toContainText("Using ");
});

test("go to definitions Lisp has not loaded, and see warnings as you type", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-live");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const editor = page.locator(".editor-host");
  const activeLine = editor.locator(".cm-activeLine");

  await editor.locator(".cm-line", { hasText: '(write-line (greet "world"))' }).getByText("greet").click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("gd");
  await expect(activeLine, "gd finds a definition in code that is not loaded").toContainText("(defun greet (name)");
  await page.getByTestId("file-tree").getByText("src").click();
  await page.getByTestId("file-tree").getByText("package.lisp").click();
  await editor.locator(".cm-line", { hasText: ":export" }).getByText("greet").click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("gd");
  await expect(page.locator(".tab.active"), "and in another file").toHaveText(/main\.lisp/);
  await expect(activeLine).toContainText("(defun greet (name)");
  await editor.locator(".cm-line", { hasText: "(defun greet" }).getByText("name").first().click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("gd");
  await expect(editor.locator(".cm-inline-error"), "a symbol nothing defines says so where it is").toHaveText("no definition of name found");

  await page.keyboard.press("Escape");
  await page.keyboard.type("Go");
  await page.keyboard.type("(defun shout (s) (concatenate 'string s missing-arg)");
  await page.keyboard.press("Escape");
  await expect(editor.locator(".cm-lintRange-warning"), "the undefined variable is marked without compiling").toHaveCount(1, { timeout: 10_000 });
  await expect(editor.locator(".cm-lintRange-warning"), "the mark is on the variable, not its whole form").toHaveText("missing-arg");
  await expect(page.locator(".panel-tab", { hasText: "Problems" }).locator(".count-badge")).toHaveText("1");
  await shots(page, "29-live-check");
  await editor.locator(".cm-line", { hasText: "missing-arg" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("0fmdt)is");
  await page.keyboard.press("Escape");
  await expect(editor.locator(".cm-line", { hasText: "(defun shout" })).toHaveText("(defun shout (s) (concatenate 'string s s))");
  await expect(editor.locator(".cm-lintRange-warning"), "fixing it clears the mark").toHaveCount(0, { timeout: 10_000 });
  expect(readFileSync(join(parent, "zen-live/src/main.lisp"), "utf8"), "checking leaves the file unsaved").not.toContain("shout");

  await page.keyboard.type("o(defun pick (s) (car s s))");
  await page.keyboard.press("Escape");
  await expect(editor.locator(".cm-lintRange-warning")).toHaveText("car", { timeout: 10_000 });
  await editor.locator(".cm-lintRange-warning").hover();
  await expect(page.locator(".cm-tooltip-hover .cm-tooltip-lint"), "hovering a mark shows its message").toContainText("CAR");
  await page.waitForTimeout(800);
  await expect(page.locator(".cm-lisp-doc"), "and not the symbol's documentation with it").toHaveCount(0);
  await page.mouse.move(5, 5);
  await page.keyboard.type("dd");
  await expect(editor.locator(".cm-lintRange-warning")).toHaveCount(0, { timeout: 10_000 });

  await page.locator(".tab", { hasText: "main.lisp" }).click();
  await editor.locator(".cm-line", { hasText: "(write-line" }).getByText("write-line").click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("gd");
  await expect(page.locator(".tab.active")).toHaveText(/stream\.lisp/);
  // Nothing signals that no check will come, so give one the time it would take.
  await page.waitForTimeout(2500);
  await expect(editor.locator(".cm-lintRange"), "SBCL's own sources are not checked, so package locks raise nothing").toHaveCount(0);
  await expect(page.locator(".tab.active .tab-lock"), "a file outside the project opens read-only").toBeVisible();
  const before = await editor.locator(".cm-content").evaluate((el) => el.textContent);
  await page.keyboard.type("xxdd");
  await page.keyboard.type("ihello");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText("stream.lisp is outside the project, so it is read-only")).toBeVisible();
  expect(await editor.locator(".cm-content").evaluate((el) => el.textContent), "neither Vim edits nor typing change it").toBe(before);
});

test("saving compiles only what changed, and gd goes to local bindings and back", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-inc");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await page.locator(".system").first().getByRole("button", { name: "Load" }).click();
  await expect(page.getByText("load zen-inc: done")).toBeVisible({ timeout: 60_000 });
  const editor = page.locator(".editor-host");
  const activeLine = editor.locator(".cm-activeLine");
  const flash = page.getByTestId("flash");

  await editor.locator(".cm-content").click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("Go");
  await page.keyboard.type("(defun added (n)");
  await page.keyboard.press("Enter");
  await page.keyboard.type("(let ((twice (* 2 n)))");
  await page.keyboard.press("Enter");
  await page.keyboard.type("(+ twice n");
  await page.keyboard.press("Escape");
  await expect(editor.locator(".cm-content")).toContainText("(defun added (n)  (let ((twice (* 2 n)))    (+ twice n)))");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(flash, "saving compiles the new function, and only it").toHaveText("Compiled added");
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await replEval(page, "(zen-inc::added 5)");
  await expect(page.locator(".presentation", { hasText: /^15$/ })).toBeVisible();

  await editor.locator(".cm-line", { hasText: "(+ twice n)" }).getByText("twice").click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("gd");
  await expect(activeLine, "gd on a LET variable goes to its binding").toContainText("(let ((twice (* 2 n)))");
  await page.keyboard.press(KEY.back);
  await expect(activeLine, "and C-o comes back").toContainText("(+ twice n)");

  await editor.locator(".cm-line", { hasText: "(* 2 n)" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("0f2r3");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(flash, "an edit recompiles only the form it is in").toHaveText("Compiled added");
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await replEval(page, "(zen-inc::added 5)");
  await expect(page.locator(".presentation", { hasText: /^20$/ })).toBeVisible();
});

test("files are checked while a load is stopped in the debugger, and a fixed error's mark goes", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-stopped");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  writeFileSync(join(parent, "zen-stopped/src/main.lisp"), '(in-package #:zen-stopped)\n\n(eval-when (:compile-toplevel) (error "stop the load"))\n');
  writeFileSync(join(parent, "zen-stopped/src/other.lisp"), "(defun other () undefined-thing)\n");
  await page.locator(".system").first().getByRole("button", { name: "Load" }).click();
  await expect(page.getByTestId("debugger"), "the load stops in the debugger").toContainText("stop the load", { timeout: 60_000 });

  await page.getByRole("button", { name: "Files" }).click();
  await page.getByTestId("file-tree").getByText("src").click();
  await page.getByTestId("file-tree").getByText("other.lisp").click();
  const editor = page.locator(".editor-host");
  await expect(editor.locator(".cm-inlay-diagnostic"), "the file is checked with the debugger open").toHaveText(["undefined variable: COMMON-LISP-USER::UNDEFINED-THING"], {
    timeout: 15_000,
  });
  await editor.locator(".cm-line").first().click({ position: { x: 3, y: 5 } });
  await page.keyboard.press("Escape");
  await page.keyboard.type("dd");
  await expect(editor.locator(".cm-lintRange"), "deleting the bad form clears its mark").toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId("debugger"), "and the load is still stopped").toContainText("stop the load");
  const statusTop = (await page.locator(".statusbar").boundingBox())!.y;
  const restartsBottom = await page.getByTestId("debugger-actions").evaluate((e) => e.getBoundingClientRect().bottom);
  expect(restartsBottom, "the restarts end above the status bar").toBeLessThanOrEqual(statusTop);
  await abortDebugger(page);
});

test("the box for a mark never covers the line the cursor is on", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-cover");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  writeFileSync(join(parent, "zen-cover/src/bad.lisp"), "(defpackage #:zen-cover-bad\n  (:use (:cl)))\n\n(defun f () 1)\n");
  await page.getByRole("button", { name: "Files" }).click();
  await page.getByTestId("file-tree").getByText("src").click();
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByTestId("settings").getByRole("button", { name: "General" }).click();
  await page.getByRole("combobox", { name: "Show problems" }).selectOption("box");
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByTestId("file-tree").getByText("bad.lisp").click();
  const editor = page.locator(".editor-host");
  const second = editor.locator(".cm-line", { hasText: "(:use" });
  await second.click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("A ");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Escape");
  await expect(editor.locator(".cm-lintRange-error").first(), "the DEFPACKAGE on line 1 is marked").toBeVisible({ timeout: 10_000 });
  await page.keyboard.type("k");
  await page.keyboard.type("j");
  const box = editor.locator(".cm-cursor-diagnostic");
  await expect(box, "the cursor on line 2 is inside the marked form").toContainText("does not designate a package");
  const [b, l] = [await box.boundingBox(), await second.boundingBox()];
  expect(b && l && (b.y >= l.y + l.height || b.y + b.height <= l.y), `the box (${JSON.stringify(b)}) leaves line 2 (${JSON.stringify(l)}) visible`).toBe(true);
  const text = await editor.locator(".cm-scroller").boundingBox();
  expect(b && text && b.y >= text.y, "and the tab bar does not hide it").toBe(true);
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByTestId("settings").getByRole("button", { name: "General" }).click();
  await page.getByRole("combobox", { name: "Show problems" }).selectOption("inline");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(editor.locator(".cm-line").first().locator(".cm-inlay-diagnostic"), "the error shows at the end of line 1").toHaveText("(:CL) does not designate a package");
});

test("a file that uses a package from an unloaded file is still checked, and a compile-time error is reported", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-uses");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  writeFileSync(join(parent, "zen-uses/src/helpers.lisp"), "(defpackage #:zen-helpers\n  (:use #:cl)\n  (:export #:hello1))\n");
  writeFileSync(
    join(parent, "zen-uses/src/uses.lisp"),
    '(defpackage #:zen-uses-main\n  (:use #:cl #:zen-helpers))\n\n(in-package #:zen-uses-main)\n\n(defun run ()\n  (hello2 "good"))\n',
  );
  await page.getByRole("button", { name: "Files" }).click();
  await page.getByTestId("file-tree").getByText("src").click();
  await page.getByTestId("file-tree").getByText("uses.lisp").click();
  const editor = page.locator(".editor-host");
  await editor.locator(".cm-line", { hasText: "(hello2" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("A ");
  await page.keyboard.press("Escape");
  const marks = editor.locator(".cm-lintRange-warning");
  await expect(marks, "the undefined function is marked though its package's file is not loaded").toHaveText(["hello2"], { timeout: 10_000 });
  const atCursor = editor.locator(".cm-cursor-diagnostic");
  const inlay = editor.locator(".cm-line", { hasText: "(hello2" }).locator(".cm-inlay-diagnostic");
  await expect(inlay, "the message shows at the end of its line").toHaveText("undefined function: ZEN-USES-MAIN::HELLO2");
  await page.keyboard.type("^l");
  await expect(atCursor, "the cursor on the mark opens no box over the code").toHaveCount(0);
  await inlay.click();
  await expect(atCursor, "clicking the message opens the full box").toContainText("undefined function: ZEN-USES-MAIN::HELLO2");
  expect(await atCursor.evaluate((el) => getComputedStyle(el).webkitUserSelect), "its text can be selected and copied").toBe("text");
  await expect(atCursor.getByRole("button", { name: "Copy" })).toBeVisible();
  await shots(page, "30-cursor-diagnostic");
  await page.keyboard.type("w");
  await expect(atCursor, "and moving the cursor closes it").toHaveCount(0);
  const boxes = page.locator(".cm-tooltip-lint:visible");
  const mark = editor.locator(".cm-lintRange-warning");
  // The pointer rests on the mark, coming from outside the editor, as a hand moves it.
  const hoverMark = async () => {
    await page.mouse.move(5, 5);
    const r = (await mark.boundingBox())!;
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2, { steps: 8 });
  };
  // A check finishing meanwhile refreshes the marks, which closes a hover box; hovering again shows it.
  await expect(async () => {
    await hoverMark();
    await expect(boxes, "hovering the mark shows its box").toHaveCount(1, { timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  await inlay.click();
  await expect(atCursor).toBeVisible();
  await expect(boxes, "clicking its message then shows one box, not two").toHaveCount(1);
  await hoverMark();
  await page.waitForTimeout(1000);
  await expect(boxes, "and hovering the mark with the box open adds none").toHaveCount(1);
  await page.mouse.move(5, 5);
  await page.keyboard.type("w");
  await expect(boxes).toHaveCount(0);

  await page.keyboard.press("ControlOrMeta+,");
  await page.getByTestId("settings").getByRole("button", { name: "General" }).click();
  await page.getByRole("combobox", { name: "Show problems" }).selectOption("box");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(inlay, "with problems in a box, no message is at the line's end").toHaveCount(0);
  await editor.locator(".cm-line", { hasText: "(hello2" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("^l");
  await expect(atCursor, "moving the cursor onto a mark shows its message").toContainText("undefined function: ZEN-USES-MAIN::HELLO2");
  await page.keyboard.type("w");
  await expect(atCursor, "and moving off it hides it").toHaveCount(0);
  await page.keyboard.type("b");
  await expect(atCursor).toHaveCount(1);
  await page.keyboard.type("a");
  await page.keyboard.type("x");
  await expect(atCursor, "typing hides it").toHaveCount(0);
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Escape");
  await expect(marks).toHaveText(["hello2"], { timeout: 10_000 });

  await page.keyboard.press("ControlOrMeta+,");
  await page.getByTestId("settings").getByRole("button", { name: "General" }).click();
  await page.getByRole("combobox", { name: "Show problems" }).selectOption("inline");
  await page.getByRole("button", { name: "Done" }).click();
  await inlay.click();
  await atCursor.getByRole("button", { name: "Ask AI to fix" }).click();
  await expect(page.locator(".chat-user").last(), "the note goes to the assistant with where it is").toContainText("undefined function: ZEN-USES-MAIN::HELLO2");
  await expect(page.locator(".chat-assistant").last()).toContainText("I replaced the call", { timeout: 15_000 });
  await expect(editor.locator(".cm-line", { hasText: "(list" }), "its edit shows in the editor").toHaveText('  (list "good"))');
  expect(readFileSync(join(parent, "zen-uses/src/uses.lisp"), "utf8")).toContain('(list "good")');
  await expect(marks, "and the check that follows clears the mark").toHaveCount(0, { timeout: 10_000 });
  await shots(page, "31-ask-ai-fix");
  await editor.locator(".cm-content").click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("u");
  await expect(editor.locator(".cm-line", { hasText: "(hello2" }), "one undo takes the assistant's edit back").toHaveCount(1);

  await page.keyboard.press("G");
  await page.keyboard.type("o(eval-when (:compile-toplevel) (error \"boom\"))");
  await page.keyboard.press("Escape");
  await expect(editor.locator(".cm-lintRange-error"), "an error while compiling is an error mark, not a stuck check").toHaveCount(1, { timeout: 10_000 });
  await page.locator(".panel-tab", { hasText: "Problems" }).click();
  await expect(page.getByTestId("problems")).toContainText("boom");
  await editor.locator(".cm-line", { hasText: "boom" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("dd");
  await expect(editor.locator(".cm-lintRange-error"), "and the next check still runs").toHaveCount(0, { timeout: 10_000 });
  await expect(marks).toHaveText(["hello2"]);
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await replEval(page, '(list :left-behind (find-package "ZEN-USES-MAIN") (find-package "ZEN-HELPERS"))');
  await expect(page.locator(".repl-buffer"), "checks leave no package or symbol behind in the image").toContainText("(:LEFT-BEHIND NIL NIL)");
});

test("a loaded file changed outside ZParen compiles only what changed", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-watch");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await page.locator(".system").first().getByRole("button", { name: "Load" }).click();
  await expect(page.getByText("load zen-watch: done")).toBeVisible({ timeout: 60_000 });
  const root = join(parent, "zen-watch");
  const flash = page.getByTestId("flash");

  // After a load ZParen records the loaded files as on disk; nothing shows when that is done.
  await page.waitForTimeout(1000);
  // As git or another editor would: the file changes on disk, not in ZParen.
  const main = join(root, "src/main.lisp");
  writeFileSync(main, readFileSync(main, "utf8").replace("Hello, ~a!", "Hi, ~a!"));
  await expect(flash, "only the changed function compiles").toHaveText("Compiled greet from disk", { timeout: 10_000 });
  await expect(page.locator(".editor-host .cm-content"), "the open file shows the new text").toContainText("Hi, ~a!");
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await replEval(page, '(zen-watch:greet "watch")');
  await expect(page.locator(".presentation", { hasText: '"Hi, watch!"' }), "and Lisp runs it").toBeVisible();

  const asd = join(root, "zen-watch.asd");
  writeFileSync(asd, readFileSync(asd, "utf8").replace(':version "0.1.0"', ':version "0.1.1"'));
  await expect(flash, "a changed .asd asks for a load").toHaveText("zen-watch.asd changed; Load zen-watch to apply it", { timeout: 10_000 });
});

test("the REPL keeps its prompt in view when the debugger opens beside it", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-pin");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await replEval(page, '(dotimes (i 80) (format t "line ~a of output long enough to wrap when the REPL narrows~%" i))');
  await expect(page.locator(".repl-buffer")).toContainText("line 79 of output");
  const focusedIn = () => page.evaluate(() => (document.activeElement?.closest(".editor-host") ? "editor" : document.activeElement?.closest(".repl") ? "repl" : "elsewhere"));
  await page.keyboard.press("ControlOrMeta+j");
  expect(await focusedIn(), "⌘J in the REPL goes back to the editor").toBe("editor");
  await page.keyboard.press("ControlOrMeta+j");
  expect(await focusedIn(), "and again to the REPL").toBe("repl");
  await page.getByTestId("repl-input").hover();
  await page.mouse.wheel(0, -5000);
  await expect(page.locator(".repl-buffer .repl-prompt").last()).not.toBeInViewport();
  await page.keyboard.press("ControlOrMeta+j");
  await page.keyboard.press("ControlOrMeta+j");
  await expect(page.locator(".repl-buffer .repl-prompt").last(), "⌘J from the editor scrolls the REPL back to its prompt").toBeInViewport();
  await expect(page.locator(".repl-buffer .cm-cursor-primary"), "with a cursor drawn where typing goes").toBeVisible();
  await replEval(page, '(error "stopped here")');
  await expect(page.locator(".repl-buffer")).toContainText("stopped here");
  const prompt = page.locator(".repl-buffer .repl-prompt").last();
  await expect(prompt, "the prompt stays in view after the debugger narrows the REPL").toBeInViewport();
});

test("a DEFPACKAGE error while compiling is a note, and later checks still run", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-wait");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  writeFileSync(join(parent, "zen-wait/src/stops.lisp"), "(defpackage #:zen-stops\n  (:use #:cl #:no-such-package))\n");
  await page.getByRole("button", { name: "Files" }).click();
  await page.getByTestId("file-tree").getByText("src").click();
  await page.getByTestId("file-tree").getByText("stops.lisp").click();
  const editor = page.locator(".editor-host");
  await editor.locator(".cm-content").click();
  await page.keyboard.press(KEY.compileFile);
  // SBCL raises this holding its package graph lock; a debugger there would stop every other compile.
  await expect(page.getByTestId("problems"), "the error is a note on the form").toContainText('"NO-SUCH-PACKAGE" does not designate any package');
  await expect(page.locator(".panel-tab", { hasText: "Problems" }).locator(".count-badge"), "once").toHaveText("1");
  await expect(page.locator(".panel-tab", { hasText: "REPL" }).locator(".count-badge"), "and no debugger opens").toHaveCount(0);

  await page.locator(".tab", { hasText: "main.lisp" }).click();
  await editor.locator(".cm-line", { hasText: "(write-line" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("o(list undefined-thing)");
  await page.keyboard.press("Escape");
  await expect(editor.locator(".cm-lintRange-warning"), "the check of another file still runs and marks it").toHaveText(["undefined-thing"], { timeout: 10_000 });
});

test("saving a file Lisp has not loaded compiles all of it, and other files see what it defines", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-fresh");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const root = join(parent, "zen-fresh");
  writeFileSync(join(root, "src/helpers.lisp"), "(defpackage #:zen-helpers\n  (:use #:cl)\n  (:export #:hello))\n\n(in-package #:zen-helpers)\n\n(defun hello (w)\n  (format nil \"hello ~a\" w))\n");
  writeFileSync(join(root, "src/caller.lisp"), "(defpackage #:zen-caller\n  (:use #:cl #:zen-helpers))\n\n(in-package #:zen-caller)\n\n(defun run ()\n  (hello \"good\"))\n");
  const editor = page.locator(".editor-host");
  const tree = page.getByTestId("file-tree");
  await page.getByRole("button", { name: "Files" }).click();
  await tree.getByText("src").click();
  await tree.getByText("caller.lisp").click();
  await expect(editor.locator(".cm-lintRange-warning"), "before its package's file is in Lisp, hello is unknown").toHaveText(["hello"], { timeout: 10_000 });

  await tree.getByText("helpers.lisp").click();
  await editor.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("flash"), "saving it unchanged still compiles it, since Lisp has none of it").toHaveText("Compiled #:zen-helpers, hello");
  await page.locator(".tab", { hasText: "caller.lisp" }).click();
  await expect(editor.locator(".cm-lintRange"), "and the other file's check now finds hello").toHaveCount(0, { timeout: 10_000 });
});

test("a file's check compiles the files it depends on first, so their functions are known", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-order");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const root = join(parent, "zen-order");
  writeFileSync(join(root, "src/package.lisp"), "(defpackage #:zen-order\n  (:use #:cl)\n  (:export #:main #:greet #:hello))\n\n(in-package #:zen-order)\n\n(defun hello (w)\n  (format nil \"hello ~a\" w))\n");
  writeFileSync(join(root, "src/main.lisp"), "(in-package #:zen-order)\n\n(defun greet (name)\n  (format nil \"Hello, ~a!\" name))\n\n(defun main ()\n  (hello \"good\")\n  (nowhere 1))\n");
  const editor = page.locator(".editor-host");
  await page.locator(".tab", { hasText: "main.lisp" }).click();
  await editor.locator(".cm-line", { hasText: "(nowhere" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("A ");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Escape");
  await expect(editor.locator(".cm-lintRange-warning"), "hello comes from package.lisp, compiled first; only nowhere is undefined").toHaveText(["nowhere"], { timeout: 10_000 });
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await replEval(page, '(list :left-behind (find-package "ZEN-ORDER"))');
  await expect(page.locator(".repl-buffer"), "and the check still leaves nothing in the image").toContainText("(:LEFT-BEHIND NIL)");

  await editor.locator(".cm-content").click();
  await page.keyboard.press(KEY.compileFile);
  await expect(page.getByTestId("problems"), "the one note is the undefined function").toContainText("NOWHERE");
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await expect(page.locator(".repl-buffer"), "⌘B loads what main.lisp depends on first, then compiles it").toContainText(/Compiled main\.lisp in [\d.]+s: 1 note/);
  await replEval(page, '(zen-order:hello "built")');
  await expect(page.locator(".presentation", { hasText: '"hello built"' })).toBeVisible();
});

test("a new Coalton project takes its dependencies from ocicl", async ({ page }) => {
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await expect(page.getByRole("radio", { name: "Common Lisp" }), "Common Lisp stays the default").toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radio", { name: "Quicklisp" }), "with Quicklisp").toHaveAttribute("aria-checked", "true");
  await page.getByRole("radio", { name: "Coalton" }).click();
  await expect(page.locator(".dialog-hint", { hasText: "coalton-toplevel" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "ocicl" }), "Coalton picks ocicl").toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radio", { name: "Quicklisp" }), "and Quicklisp's 2024 Coalton is not offered").toBeDisabled();
  // Without ocicl set up, as on CI, the hint says how to set it up instead.
  await expect(page.locator(".dialog-hint", { hasText: /cannot read \.ct files|ocicl is not set up/ })).toBeVisible();
  await page.getByRole("radio", { name: "Common Lisp" }).click();
  await expect(page.getByRole("radio", { name: "Quicklisp" }), "Common Lisp can use Quicklisp again").toBeEnabled();
  // Creating one would download and compile Coalton, which the Rust test of the template avoids.
  await page.getByRole("button", { name: "Cancel" }).click();
});

test("a project being created is not created again by a second Create", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  let creates = 0;
  page.on("websocket", (ws) => ws.on("framesent", (f) => (creates += /"type":"newProject"/.test(String(f.payload)) ? 1 : 0)));
  await page.reload();
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-once");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("button", { name: "Creating…" }), "the dialog shows the create is under way").toBeDisabled();
  await page.getByPlaceholder("my-app").press("Enter");
  await expect(page.locator(".tab.active")).toHaveText(/main\.lisp/, { timeout: 60_000 });
  await expect(page.locator(".dialog"), "the dialog closes").toHaveCount(0);
  expect(creates, "one request creates the project").toBe(1);
});

test("a Coalton type error from ⌘Enter is a note on the expression Coalton blames, not the debugger", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-blame");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  // A stand-in for Coalton's interface; the real Coalton is a large download.
  const standIn = join(process.cwd(), "crates/zparen-core/tests/fixtures/coalton-stand-in.lisp");
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await replEval(page, `(load "${standIn}")`);
  await expect(page.locator(".presentation", { hasText: /^T$/ })).toBeVisible({ timeout: 20_000 });
  writeFileSync(join(parent, "zen-blame/src/main.lisp"), "(in-package :cl-user)\n\n(coalton:coalton-toplevel\n  (coalton:define w (bad 1)))\n");
  await page.locator(".tab", { hasText: "main.lisp" }).click();
  const editor = page.locator(".editor-host");
  await editor.locator(".cm-line", { hasText: "(coalton:define w" }).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(editor.locator(".cm-inline-error")).toHaveText("compile failed");
  await expect(editor.locator(".cm-lintRange-error").first()).toHaveText("(bad 1)");
  await page.locator(".panel-tab", { hasText: "Problems" }).click();
  await expect(page.getByTestId("problems"), "in Coalton's words").toContainText("Ambiguous predicate");
  await expect(page.getByTestId("debugger")).toHaveCount(0);

  // The Documentation panel shows Coalton's manual for Coalton's operators and library, and its search finds Coalton classes.
  const manual: string[] = [];
  await page.route("https://coalton-lang.github.io/**", (route) => {
    manual.push(route.request().url());
    // As in the reference, an anchor at the end of each heading, which has its own id.
    const body = '<h1>Coalton manual</h1><h1 id="package-coalton">Package COALTON<a name="coalton-package"></a></h1><h4 id="shape-class">Shape<a name="coalton-shape-class"></a></h4>';
    return route.fulfill({ contentType: "text/html", headers: { "access-control-allow-origin": "*" }, body });
  });
  await editor.locator(".cm-line", { hasText: "(coalton:define w" }).getByText("define").click();
  await page.keyboard.press("ControlOrMeta+Shift+D");
  const docs = page.getByTestId("docs");
  await expect(page.frameLocator("[data-testid=coalton-manual]").locator("h1").first()).toHaveText("Coalton manual");
  await expect(docs.getByTestId("coalton-manual")).toHaveAttribute("src", "https://coalton-lang.github.io/manual/operators/define/");
  // The REPL moves to a package whose AND and LET are Coalton's, as in a package that uses Coalton's prelude.
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await replEval(page, "(defpackage #:zen-ct (:use #:cl) (:shadow #:and #:let))");
  await replEval(page, "(setf (get 'zen-ct::and :coalton-repl-context) :expression (get 'zen-ct::let :coalton-repl-context) :expression)");
  await replEval(page, "(in-package #:zen-ct)");
  await expect.poll(() => page.evaluate(() => (window as unknown as { zenRepl: { state: { doc: { toString(): string } } } }).zenRepl.state.doc.toString())).toMatch(/ZEN-CT> $/);
  await docs.getByPlaceholder("Search symbols in every package").fill("shape");
  await docs.getByTestId("apropos").locator("li", { hasText: "coalton:shape" }).click();
  await expect(docs.getByTestId("coalton-manual")).toHaveAttribute("src", "https://coalton-lang.github.io/reference/#shape-class");
  await expect(docs.getByLabel("Coalton manual"), "the panel's own lookups run as Lisp").toBeVisible();
  await expect(page.getByTestId("debugger"), "and open no debugger").toHaveCount(0);
  await expect(page.locator(".repl-buffer"), "nor print in the REPL").not.toContainText("Unknown variable");
  await docs.getByPlaceholder("Search symbols in every package").fill("coalton:sha");
  await expect(docs.getByTestId("apropos").locator("li"), "a package prefix searches that package").toHaveText([/^coalton:shape/]);
  await docs.getByPlaceholder("Search symbols in every package").fill("");
  await docs.getByRole("tab", { name: "Docstring" }).click();
  await expect(docs.locator(".docs-text")).toContainText("Coalton class SHAPE :A");
  await docs.getByRole("button", { name: "Package coalton" }).click();
  await expect(docs.getByTestId("coalton-manual"), "its package's part of the reference, by its heading's id").toHaveAttribute("src", "https://coalton-lang.github.io/reference/#package-coalton");
  await docs.getByLabel("Coalton manual").selectOption("Debugging");
  await expect(docs.getByTestId("coalton-manual"), "and the manual's own pages").toHaveAttribute("src", "https://coalton-lang.github.io/manual/topics/debugging/");
  expect(manual.length, "the manual loads in the panel").toBeGreaterThan(0);
});

test("a .coal file compiles with Coalton, on ⌘B and again on save", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-coal");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const standIn = join(process.cwd(), "crates/zparen-core/tests/fixtures/coalton-stand-in.lisp");
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await replEval(page, `(load "${standIn}")`);
  await expect(page.locator(".presentation", { hasText: /^T$/ })).toBeVisible({ timeout: 20_000 });
  writeFileSync(join(parent, "zen-coal/src/shapes.coal"), "(package zen-shapes)\n\n(define area 42)\n");
  const tree = page.getByTestId("file-tree");
  await tree.locator(".tree-row", { hasText: /^▸\s*src$/ }).click();
  const row = tree.locator(".tree-row", { hasText: "shapes.coal" });
  await expect(row, "shown as Lisp source").toHaveClass(/\blisp\b/);
  await row.click();
  await expect(page.locator(".tab.active")).toHaveText(/shapes\.coal/);

  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.press(KEY.compileFile);
  await expect(page.locator(".repl-notice", { hasText: "Compiled shapes.coal" })).toBeVisible({ timeout: 20_000 });
  await replEval(page, "(symbol-value (find-symbol \"AREA\" \"ZEN-SHAPES\"))");
  await expect(page.locator(".presentation", { hasText: /^42$/ })).toBeVisible();

  await page.locator(".editor-host .cm-line", { hasText: "(define area 42)" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("$hr3");
  await expect(page.locator(".editor-host .cm-line", { hasText: "(define area 43)" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("flash")).toHaveText("Compiled shapes.coal");
  await replEval(page, "(symbol-value (find-symbol \"AREA\" \"ZEN-SHAPES\"))");
  await expect(page.locator(".presentation", { hasText: /^43$/ })).toBeVisible();
  await expect(page.getByTestId("debugger")).toHaveCount(0);
});

test("a new project can take its dependencies from ocicl", async ({ page }) => {
  test.skip(!existsSync(join(homedir(), ".local/share/ocicl/ocicl-runtime.lisp")), "ocicl is not set up on this Mac");
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-oc");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("radio", { name: "ocicl" }).click();
  await expect(page.locator(".dialog-hint", { hasText: "pinned in ocicl.csv" })).toBeVisible();
  await shots(page, "32-new-project-ocicl");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const root = join(parent, "zen-oc");
  expect(existsSync(join(root, "ocicl.csv")), "the project pins its dependencies in ocicl.csv").toBe(true);
  expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain("ocicl/");
  await expect(page.getByTestId("file-tree").getByText("ocicl.csv")).toBeVisible();
  const managers = page.locator(".managers");
  await expect(managers, "ocicl manages it").toContainText("ocicl");
  await expect(managers, "and the global Quicklisp stays out").not.toContainText("Quicklisp");
  await page.locator(".system").first().getByRole("button", { name: "Load" }).click();
  await expect(page.getByText("load zen-oc: done")).toBeVisible({ timeout: 60_000 });
});

test("the project menu creates, opens and closes projects, asking about unsaved files first", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-first");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const editor = page.locator(".editor-host");
  await editor.locator(".cm-line", { hasText: "(defun main" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("O; not saved yet");
  await page.keyboard.press("Escape");

  const projectMenu = page.locator(".project-menu");
  await projectMenu.getByRole("button", { name: "zen-first" }).click();
  await shots(page, "33-project-menu");
  await projectMenu.getByRole("menuitem", { name: /New Project/ }).click();
  await page.getByPlaceholder("my-app").fill("zen-second");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  const ask = page.getByRole("alertdialog");
  await expect(ask, "leaving a project with unsaved files asks first").toContainText("Save changes to zen-first first?");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(editor, "cancelling keeps the project and the edit").toContainText("; not saved yet");

  await projectMenu.getByRole("button", { name: "zen-first" }).click();
  await projectMenu.getByRole("menuitem", { name: /New Project/ }).click();
  await page.getByPlaceholder("my-app").fill("zen-second");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await ask.getByRole("button", { name: "Don't Save" }).click();
  await expect(projectMenu.getByRole("button", { name: "zen-second" }), "the new project opens").toBeVisible({ timeout: 60_000 });
  await expect(page.locator(".tab")).toHaveText([/main\.lisp/]);
  await expect(editor).not.toContainText("; not saved yet");

  await projectMenu.getByRole("button", { name: "zen-second" }).click();
  await projectMenu.getByRole("menuitem", { name: /^zen-first/ }).click();
  await expect(projectMenu.getByRole("button", { name: "zen-first" }), "a recent project opens from the menu").toBeVisible({ timeout: 60_000 });
  await projectMenu.getByRole("button", { name: "zen-first" }).click();
  await projectMenu.getByRole("menuitem", { name: "Close Project" }).click();
  await expect(page.getByText("A live Common Lisp workbench on SBCL.")).toBeVisible();
});

test("new project names are lowercased as typed, and fields are not autocorrected", async ({ page }) => {
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  const name = page.getByPlaceholder("my-app");
  const location = page.getByPlaceholder("/Users/you/projects");
  const create = page.getByRole("button", { name: "Create" });
  for (const [attr, value] of [["autocapitalize", "off"], ["autocorrect", "off"], ["spellcheck", "false"]]) {
    await expect(name, `the name field has ${attr}=${value}`).toHaveAttribute(attr, value);
    await expect(location).toHaveAttribute(attr, value);
  }
  await location.fill("");
  await expect(page.locator(".dialog-hint", { hasText: "Choose the folder" }), "an empty location says what is missing").toBeVisible();
  await location.fill(tmpdir());
  await name.fill("My-App");
  await expect(name, "capitals become lowercase").toHaveValue("my-app");
  await expect(create).toBeEnabled();
  await name.fill("2fast");
  await expect(page.locator(".error-hint"), "a name that cannot be used says why").toHaveText("Use letters, digits and dashes, starting with a letter.");
  await expect(create).toBeDisabled();
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.keyboard.press("ControlOrMeta+Shift+P");
  const palette = page.getByPlaceholder("Type a command…");
  await expect(palette, "every one-line field is left as typed").toHaveAttribute("autocorrect", "off");
  await expect(palette).toHaveAttribute("autocapitalize", "off");
});

test("the Packages tab lists, adds and removes the project's dependencies", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-pkgs");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const asd = join(parent, "zen-pkgs", "zen-pkgs.asd");
  await page.locator(".sidebar-modes").getByRole("button", { name: "Packages" }).click();
  const panel = page.getByTestId("packages");
  await expect(panel).toContainText("No dependencies yet");

  await panel.getByRole("button", { name: "Add" }).click();
  await page.getByRole("dialog", { name: "Add a dependency to zen-pkgs" }).getByRole("textbox").fill("split-seq");
  await expect(page.getByTestId("dependency-results").locator(".item").first()).toContainText("split-sequence");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("output")).toContainText("fetch split-sequence · finished", { timeout: 60_000 });
  expect(readFileSync(asd, "utf8")).toContain(':depends-on ("split-sequence")');
  const row = panel.getByTestId("dep-split-sequence");
  await expect(row.locator(".pkg-source"), "the panel shows where it comes from").toHaveText("Quicklisp");
  await expect(row.locator(".pkg-version"), "and in which release").not.toHaveText("—");
  await shots(page, "34-packages");

  await row.hover();
  await row.getByTitle("Remove split-sequence").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await expect(row, "removing it takes it out of the list").toHaveCount(0);
  expect(readFileSync(asd, "utf8"), "and out of the .asd").toContain(":depends-on ()");
});

test("Run calls a system's entry point in the REPL", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-run");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const main = page.locator(".system", { has: page.locator(".name", { hasText: /^zen-run$/ }) });
  const tests = page.locator(".system", { has: page.locator(".name", { hasText: /^zen-run\/tests$/ }) });
  await expect(tests.getByRole("button", { name: "Run" }), "a system without an entry point has no Run").toHaveCount(0);
  await main.getByRole("button", { name: "Run" }).click();
  await expect(page.locator(".repl-buffer"), "Run loads the system and calls zen-run:main").toContainText("Hello, world!", { timeout: 60_000 });
  await expect(page.locator(".repl-buffer")).toContainText('(uiop:call-function "zen-run:main")');
  await page.locator(".status-pill").click();
  await expect(page.locator(".repl-buffer"), "a new Lisp loads what Run loaded").toContainText("Loading zen-run, as in the last session", { timeout: 60_000 });
});

test("the title bar says when a project has no startup image or an old one, and Settings keeps it saved", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-image");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const chip = page.getByTestId("image-chip");
  await expect(chip, "a new project has no image").toHaveText("Save startup image");

  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByTestId("settings");
  await settings.getByRole("button", { name: "Lisp", exact: true }).click();
  await settings.getByRole("switch", { name: "Keep a startup image up to date" }).check();
  await settings.getByRole("button", { name: "Done" }).click();
  await page.locator(".system", { has: page.locator(".name", { hasText: /^zen-image$/ }) }).getByRole("button", { name: "Load" }).click();
  await expect(page.getByText("load zen-image: done")).toBeVisible({ timeout: 60_000 });
  await expect(chip, "a load saves the missing image, and a fresh one needs no notice").toHaveCount(0, { timeout: 60_000 });

  const main = join(parent, "zen-image", "src", "main.lisp");
  writeFileSync(main, readFileSync(main, "utf8") + "\n(defun later () 2)\n");
  await expect(chip, "a changed file makes it old").toHaveText("Startup image out of date", { timeout: 15_000 });
  await expect(chip).toHaveAttribute("title", /main\.lisp changed since it was saved/);
  await chip.click();
  await expect(chip, "a click saves it again").toHaveCount(0, { timeout: 60_000 });
  await page.locator(".status-pill").click();
  await expect(page.locator(".status-pill"), "Lisp starts from it").toContainText("Lisp running · startup image", { timeout: 60_000 });
});

test("the sidebar and the right panel resize by their edges, and keep their widths", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-size");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const sidebar = page.locator(".sidebar");
  const width = async (l: typeof sidebar) => Math.round((await l.boundingBox())!.width);
  const drag = async (handle: ReturnType<Page["getByRole"]>, dx: number) => {
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + 200, { steps: 8 });
    await page.mouse.up();
  };
  const before = await width(sidebar);
  await drag(page.getByRole("separator", { name: "Sidebar width" }), 100);
  expect(await width(sidebar), "dragging the edge right widens the sidebar").toBe(before + 100);
  await page.reload();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  expect(await width(sidebar), "and the width is kept").toBe(before + 100);
  await page.getByRole("separator", { name: "Sidebar width" }).dblclick();
  expect(await width(sidebar), "double-click restores the default").toBe(240);
  await page.getByRole("separator", { name: "Sidebar width" }).focus();
  await page.keyboard.press("ArrowRight");
  expect(await width(sidebar), "the arrow keys move the edge too").toBe(256);

  await page.getByTitle(`Inspector (${shown("⌥⌘I", "Ctrl+Alt+I")})`).click();
  const right = page.locator(".workspace > .right");
  const rightBefore = await width(right);
  await drag(page.getByRole("separator", { name: "Panel width" }), -120);
  expect(await width(right), "dragging the right panel's edge left widens it").toBe(rightBefore + 120);
});

test("completion of package, system and symbol names", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-comp");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const editor = page.locator(".editor-host");
  const options = page.locator(".cm-tooltip-autocomplete li");
  await page.getByTestId("file-tree").getByText("src").click();
  await page.getByTestId("file-tree").getByText("package.lisp").click();
  await editor.locator(".cm-line", { hasText: "(:use #:cl)" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("o(:local-nicknames (#:s #:split-seq");
  await expect(options.first(), "a package not loaded yet completes from the systems the catalogs list").toContainText("split-sequence", { timeout: 10_000 });
  // CodeMirror ignores Enter for 75ms after the list changes, so a key meant for the old list does not pick from the new.
  await page.waitForTimeout(200);
  await page.keyboard.press("Enter");
  await expect(editor.locator(".cm-line", { hasText: "local-nicknames" })).toContainText("(#:s #:split-sequence");
  await page.keyboard.press("Escape");

  await page.locator(".tab", { hasText: "main.lisp" }).click();
  await editor.locator(".cm-line", { hasText: "(in-package" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("O(in-package :zen-c");
  await expect(options.first(), "and the project's own").toContainText("zen-comp", { timeout: 10_000 });
  await page.waitForTimeout(200);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");

  // Symbols: locals and the file's own names first, the call's keyword arguments, and each one's argument list.
  const list = page.locator(".cm-tooltip-autocomplete");
  const next = async (text: string) => {
    await page.keyboard.press("Escape");
    if (await list.isVisible()) await page.keyboard.press("Escape");
    await page.keyboard.type(`Go${text}`);
  };
  await next("(defun scale-rows (rows &key factor) (let ((total-count 0)) (tot");
  await expect(options.first(), "a local in scope comes first").toContainText("total-count", { timeout: 10_000 });
  await expect(options.first()).toContainText("local");
  await next("(scal");
  await expect(options.first(), "then a name the file defines, though Lisp does not know it yet").toContainText("scale-rows", { timeout: 10_000 });
  await expect(list).toContainText("scale-float");
  await next("(find 1 '(1) :te");
  await expect(options.nth(0), "the call's keyword arguments come first").toContainText(":test", { timeout: 10_000 });
  await expect(options.nth(1)).toContainText(":test-not");
  await expect(options.nth(0)).toContainText("argument");
  await next("(mapc");
  await expect(options.first()).toContainText("mapc", { timeout: 10_000 });
  await expect(page.locator(".cm-completionInfo"), "the selected name's argument list and documentation").toContainText("(mapc function list &rest more-lists)");
  await expect(page.locator(".cm-completionInfo")).toContainText("Apply FUNCTION to successive");
  await expect(list, "SBCL's names that start with % stay out").not.toContainText("%make");
  await shots(page, "completion");
});

test("a new session loads the systems the last one loaded, and ⌘B loads a file's dependencies", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-again");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const root = join(parent, "zen-again");
  const asd = join(root, "zen-again.asd");
  writeFileSync(asd, readFileSync(asd, "utf8").replace(":depends-on ()", ':depends-on ("split-sequence")'));
  writeFileSync(
    join(root, "src/main.lisp"),
    '(in-package #:zen-again)\n\n(defun greet (name)\n  (format nil "Hello, ~a!" name))\n\n(defun parts (s)\n  (split-sequence:split-sequence #\\, s))\n\n(defun main ()\n  (write-line (greet "world")))\n',
  );
  const repl = page.locator(".repl-buffer");

  await page.locator(".tab", { hasText: "main.lisp" }).click();
  await expect(page.locator(".editor-host .cm-content")).toContainText("split-sequence:split-sequence");
  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.press(KEY.compileFile);
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await expect(repl, "⌘B loads split-sequence first, so the file compiles").toContainText(/Compiled main\.lisp in [\d.]+s: 0 notes/, { timeout: 60_000 });

  await page.locator(".system").first().getByRole("button", { name: "Load" }).click();
  await expect(page.getByText("load zen-again: done")).toBeVisible({ timeout: 60_000 });
  await page.locator(".status-pill").click();
  await expect(repl, "a new Lisp loads what the last one loaded").toContainText("Loading zen-again, as in the last session", { timeout: 60_000 });
  await expect(page.getByText("load zen-again: done"), "the reload finishes, after the first load's message").toHaveCount(2, { timeout: 60_000 });
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await replEval(page, '(zen-again::parts "a,b")');
  await expect(repl, "with split-sequence loaded again").toContainText('("a" "b")');
});

test("a check in a new session loads the system's dependencies, so a package they define is known", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-nick");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const root = join(parent, "zen-nick");
  const asd = join(root, "zen-nick.asd");
  writeFileSync(asd, readFileSync(asd, "utf8").replace(":depends-on ()", ':depends-on ("split-sequence")'));
  writeFileSync(
    join(root, "src/package.lisp"),
    "(defpackage #:zen-nick\n  (:use #:cl)\n  (:local-nicknames (#:s #:split-sequence))\n  (:export #:main))\n\n(in-package #:zen-nick)\n\n(defun parts (x)\n  (s:split-sequence #\\, x)\n  (nowhere))\n",
  );
  const editor = page.locator(".editor-host");
  await page.getByTestId("file-tree").getByText("src").click();
  await page.getByTestId("file-tree").getByText("package.lisp").click();
  await expect(editor.locator(".cm-lintRange-warning"), "the check reached the end of the file").toHaveText(["nowhere"], { timeout: 60_000 });
  await expect(editor.locator(".cm-lintRange-error"), "split-sequence is known to the DEFPACKAGE").toHaveCount(0);
});

test("themes: built-in ones per appearance, and the user's own from the themes folder", async ({ page }) => {
  await fresh(page);
  const settings = page.getByTestId("settings");
  const color = (token: string) => page.evaluate((t) => getComputedStyle(document.documentElement).getPropertyValue(t).trim(), token);
  await page.keyboard.press("ControlOrMeta+,");
  await settings.getByRole("combobox", { name: "Dark theme" }).selectOption({ label: "Nord" });
  await settings.getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => color("--bg"), "Nord's background").toBe("#2e3440");
  await settings.getByRole("button", { name: "Light", exact: true }).click();
  await expect.poll(() => color("--bg"), "the light theme is ZParen's own").toBe("#fbfbfa");

  const dir = (await settings.getByTestId("themes-dir").textContent())!;
  writeFileSync(join(dir, "paper.json"), JSON.stringify({ name: "Paper", kind: "light", colors: { bg: "#fffff0", "--syn-string": "#a31515" } }));
  writeFileSync(join(dir, "broken.json"), JSON.stringify({ kind: "light", colors: { background: "#fff" } }));
  await settings.getByRole("button", { name: "Reload Themes" }).click();
  await expect(settings.getByTestId("theme-problem"), "a mistake in a file is named").toHaveText('broken.json: no color is named "background"');
  await settings.getByRole("combobox", { name: "Light theme" }).selectOption({ label: "Paper" });
  await expect.poll(() => color("--bg"), "the user's theme applies").toBe("#fffff0");
  expect(await color("--syn-string")).toBe("#a31515");
  expect(await color("--text"), "colors it leaves out keep ZParen's").toBe("#1d1d1f");
  await shots(page, "30-settings-theme");
  await settings.getByRole("combobox", { name: "Light theme" }).selectOption({ label: "ZParen Light" });
  await settings.getByRole("combobox", { name: "Dark theme" }).selectOption({ label: "ZParen Dark" });
  await settings.getByRole("button", { name: "Match System" }).click();
  await expect.poll(() => color("--syn-string"), "switching back removes the theme's colors").toBe("#b4521b");
});

test("a plugin adds a command with a key, a setting, a save hook and a REPL command", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-plug");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const settings = page.getByTestId("settings");
  await page.keyboard.press("ControlOrMeta+,");
  await settings.getByRole("button", { name: "Plugins", exact: true }).click();
  const plugin = join((await settings.getByTestId("plugins-dir").textContent())!, "demo.lisp");
  const example = join(dirname(plugin), "insert-datetime.lisp");
  writeFileSync(
    plugin,
    `(defpackage #:demo (:use #:cl) (:local-nicknames (#:zp #:zparen-plugin)))
(in-package #:demo)
(zp:define-setting wrap-with :type :choice :choices ("time" "progn") :default "time" :title "Wrap with")
(zp:define-command wrap-form (context) (:title "Wrap Form" :key "Mod-Alt-j")
  (let ((form (zp:context-form context)))
    (zp:replace-range (zp:form-start form) (zp:form-end form) (format nil "(~a ~a)" (zp:setting 'wrap-with) (zp:form-text form)))))
(zp:add-hook :before-save
  (lambda (path text)
    (declare (ignore path))
    (let ((at (search ";; todo" text))) (when at (zp:replace-range at (+ at 7) ";; done")))))
(zp:add-hook :repl-input
  (lambda (input) (when (string= (string-trim " " input) ",hello") (format t "hello from a plugin~%") :handled)))
`,
  );
  try {
    await settings.getByRole("button", { name: "Reload Plugins" }).click();
    await expect(settings.getByTestId("plugin")).toHaveText(["demo"]);
    await expect(settings.getByRole("combobox", { name: "demo: Wrap with" })).toHaveValue("time");
    await shots(page, "31-settings-plugins");
    await settings.getByRole("button", { name: "Done" }).click();

    const editor = page.locator(".editor-host");
    await editor.locator(".cm-line", { hasText: "(defun greet" }).click();
    await page.keyboard.press("ControlOrMeta+Alt+j");
    await expect(editor.locator(".cm-content"), "the plugin's key runs its command").toContainText("(time (defun greet");
    await page.keyboard.press("ControlOrMeta+z");

    await page.keyboard.press("ControlOrMeta+,");
    await settings.getByRole("button", { name: "Plugins", exact: true }).click();
    await settings.getByRole("combobox", { name: "demo: Wrap with" }).selectOption("progn");
    await settings.getByRole("button", { name: "Done" }).click();
    await editor.locator(".cm-line", { hasText: "(defun greet" }).click();
    await page.keyboard.press("ControlOrMeta+Shift+P");
    await page.getByPlaceholder("Type a command…").fill("Wrap Form");
    await page.keyboard.press("Enter");
    await expect(editor.locator(".cm-content"), "the palette runs it, with the setting's new value").toContainText("(progn (defun greet");
    await page.keyboard.press("ControlOrMeta+z");

    await editor.locator(".cm-line").first().click();
    await page.keyboard.press("Escape");
    await page.keyboard.type("O;; todo");
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+s");
    const main = join(parent, "zen-plug/src/main.lisp");
    await expect.poll(() => readFileSync(main, "utf8"), { message: "the before-save hook edits what is written" }).toContain(";; done");
    await expect(editor.locator(".cm-content"), "and the editor shows the edit").toContainText(";; done");

    copyFileSync("examples/plugins/insert-datetime.lisp", example);
    await page.keyboard.press("ControlOrMeta+Shift+P");
    await page.getByPlaceholder("Type a command…").fill("Reload Plugins");
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+Shift+P");
    await page.getByPlaceholder("Type a command…").fill("Insert Date and Time");
    await expect(page.locator(".palette"), "the example plugin's command shows its Emacs keys").toContainText("C-c t");
    await page.keyboard.press("Escape");
    await editor.locator(".cm-line", { hasText: ";; done" }).click();
    await page.keyboard.press("Control+c");
    await page.keyboard.press("t");
    await expect(editor.locator(".cm-line").first(), "C-c t inserts the date and time").toHaveText(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/);

    await page.keyboard.press("ControlOrMeta+Shift+/");
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    const rows = help.locator("section", { has: page.locator("th", { hasText: /^Plugins$/ }) }).locator("tbody tr");
    await expect(rows, "the shortcuts screen lists the plugins' keys").toHaveText([MAC ? /Wrap Form.*from demo.*⌥⌘J/ : /Wrap Form.*from demo.*Ctrl\+Alt\+J/, /Insert Date and Time.*from insert-datetime.*C-c t/]);
    await page.keyboard.press("Escape");

    await page.locator(".panel-tab", { hasText: "REPL" }).click();
    await replEval(page, ",hello");
    await expect(page.locator(".repl-buffer"), "a REPL hook handles its own command").toContainText("hello from a plugin");
  } finally {
    rmSync(plugin, { force: true });
    rmSync(example, { force: true });
  }
});

test("word wrap turns on and off from ⌥Z and Settings", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-wrap");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const content = page.locator(".editor-host .cm-content");
  await expect(content, "lines do not wrap at first").not.toHaveClass(/cm-lineWrapping/);
  await content.click();
  await page.keyboard.press("Alt+z");
  await expect(content, "⌥Z wraps them").toHaveClass(/cm-lineWrapping/);
  await page.keyboard.press("ControlOrMeta+,");
  await expect(page.getByTestId("settings").getByRole("switch", { name: "Wrap long lines" })).toBeChecked();
  await page.getByTestId("settings").getByRole("switch", { name: "Wrap long lines" }).uncheck();
  await page.getByTestId("settings").getByRole("button", { name: "Done" }).click();
  await expect(content, "and Settings turns it off").not.toHaveClass(/cm-lineWrapping/);
});

test("with the setting on, the REPL follows the package of the file being edited", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-follow");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const pkg = page.getByTitle("Current package");
  await expect(pkg, "off by default").toHaveValue("COMMON-LISP-USER");

  await page.keyboard.press("ControlOrMeta+,");
  await page.getByTestId("settings").getByRole("switch", { name: "Follow the file being edited" }).check();
  await page.getByTestId("settings").getByRole("button", { name: "Done" }).click();
  await expect(pkg, "Lisp has no ZEN-FOLLOW until the system loads").toHaveValue("COMMON-LISP-USER");

  await page.locator(".system").first().getByRole("button", { name: "Load" }).click();
  await expect(pkg, "the load brings the file's package, and the REPL follows").toHaveValue("ZEN-FOLLOW", { timeout: 60_000 });

  await replEval(page, "(in-package :cl-user)");
  await expect(pkg).toHaveValue("COMMON-LISP-USER");
  await page.getByTestId("file-tree").locator(".tree-row", { hasText: "zen-follow.asd" }).click();
  await expect(page.locator(".tab.active")).toHaveText(/zen-follow\.asd/);
  await expect(pkg, "a package typed in the REPL holds in a file without in-package").toHaveValue("COMMON-LISP-USER");
  await page.locator(".tab", { hasText: "main.lisp" }).click();
  await expect(pkg, "back in main.lisp, the REPL follows again").toHaveValue("ZEN-FOLLOW");
});

test("the right panel keeps a tab for each view opened, and each view stays as it was", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-right-tabs");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const palette = async (name: string) => {
    await page.keyboard.press("ControlOrMeta+Shift+P");
    await page.getByPlaceholder("Type a command…").fill(name);
    await expect(page.locator(".palette .item.selected")).toContainText(name);
    await page.keyboard.press("Enter");
  };
  const tabs = page.getByRole("tablist", { name: "Panels" });

  await palette("Toggle Learn Lisp");
  await expect(page.getByTestId("learn")).toBeVisible();
  await expect(tabs, "one view needs no tabs").toHaveCount(0);

  await palette("Toggle AI Assistant");
  await expect(page.getByTestId("learn")).toBeHidden();
  await expect(tabs.getByRole("tab")).toHaveText(["Learn", "Assistant"]);
  await expect(tabs.getByRole("tab", { name: "Assistant" })).toHaveAttribute("aria-selected", "true");
  await page.locator(".chat-input textarea").fill("a question half typed");

  await tabs.getByRole("tab", { name: "Learn" }).click();
  await expect(page.getByTestId("learn"), "the tab goes back to Learn").toBeVisible();
  await expect(page.locator(".chat-input textarea")).toBeHidden();

  await palette("Toggle Documentation");
  await expect(tabs.getByRole("tab")).toHaveText(["Learn", "Assistant", "Docs"]);
  await shots(page, "43-right-panel-tabs");
  await expect(page.locator(".repl"), "looking for a course in a project without one is not an error").not.toContainText("course");
  await page.keyboard.press("Control+Tab");
  await expect(tabs.getByRole("tab", { name: "Learn" }), "⌃Tab goes round to the first").toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Control+Tab");
  await expect(page.locator(".chat-input textarea"), "the Assistant kept what was typed").toHaveValue("a question half typed");
  await page.keyboard.press("Control+Shift+Tab");
  await expect(page.getByTestId("learn")).toBeVisible();

  await page.getByTestId("learn").getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".workspace > .right"), "Close closes the panel").toHaveCount(0);
  await page.getByTitle(`Inspector (${shown("⌥⌘I", "Ctrl+Alt+I")})`).click();
  await expect(tabs.getByRole("tab"), "and its tabs come back with it").toHaveText(["Learn", "Assistant", "Docs", "Inspector"]);
});

test("the sidebar hides and shows from the title bar, its key, and what opens it", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-sidebar");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const sidebar = page.locator(".sidebar");
  const editor = page.locator(".editor-host").first();
  const shown = (await editor.boundingBox())!.width;

  await page.getByRole("button", { name: "Hide sidebar" }).click();
  await expect(sidebar).toHaveCount(0);
  await expect.poll(async () => (await editor.boundingBox())!.width, "the editor takes its room").toBeGreaterThan(shown + 100);
  await page.reload();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await expect(sidebar, "it stays hidden after a reload").toHaveCount(0);

  await shots(page, "45-sidebar-hidden");
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await expect(sidebar).toBeVisible();
  await page.keyboard.press(process.platform === "darwin" ? "Control+Meta+s" : "Control+Shift+e");
  await expect(sidebar, "its key hides it").toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(sidebar, "searching shows it, at Search").toBeVisible();
  await expect(sidebar.locator(".sidebar-modes .on")).toHaveText("Search");

  await page.keyboard.press("ControlOrMeta+Shift+P");
  await page.getByPlaceholder("Type a command…").fill("Hide Sidebar");
  await page.keyboard.press("Enter");
  await expect(sidebar, "and the palette hides it").toHaveCount(0);
});

test("the right panel moves to a window of its own and back, and keeps what it holds", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-panel-window");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await page.keyboard.press("ControlOrMeta+l");
  const editor = page.locator(".editor-host").first();
  const docked = (await editor.boundingBox())!.width;
  await page.locator(".chat-input textarea").fill("kept while it moves");

  const opening = page.waitForEvent("popup");
  await page.getByTestId("right-panel").getByRole("button", { name: "Move the panel to its own window" }).click();
  const win = await opening;
  await expect(page.getByTestId("right-panel"), "the main window no longer shows it").toHaveCount(0);
  await expect.poll(async () => (await editor.boundingBox())!.width, "the editor takes its column").toBeGreaterThan(docked + 100);
  const panel = win.getByTestId("right-panel");
  await expect(panel.locator(".right-header .title")).toHaveText("Assistant");
  await expect(win, "the window is named after the view").toHaveTitle("Assistant");
  await expect(win.locator(".chat-input textarea"), "the chat keeps what was typed").toHaveValue("kept while it moves");
  expect(await win.locator(".right-header").evaluate((e) => getComputedStyle(e).borderBottomStyle), "with the app's styles").toBe("solid");
  await win.locator(".chat-input textarea").fill("typed in the panel's window");
  const bg = (p: Page) => p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg"));
  expect(await bg(win), "and the theme's colors").toBe(await bg(page));

  // The app's shortcuts work in it, and the panel's tabs too.
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await page.getByPlaceholder("Type a command…").fill("Toggle Documentation");
  await page.keyboard.press("Enter");
  await expect(win.getByRole("tablist", { name: "Panels" }).getByRole("tab")).toHaveText(["Assistant", "Docs"]);
  await expect(win).toHaveTitle("Docs");
  await win.locator(".chat-input textarea").press("Control+Tab");
  await expect(win.getByRole("tab", { name: "Assistant" }), "⌃Tab in the panel's window").toHaveAttribute("aria-selected", "true");

  // Back into the main window, with what was typed.
  const closed = win.waitForEvent("close");
  await panel.locator(".right-view:not([hidden])").getByRole("button", { name: "Move the panel back into the main window" }).click();
  await closed;
  await expect(page.getByTestId("right-panel").locator(".chat-input textarea")).toHaveValue("typed in the panel's window");

  // Closing the window closes the panel, and the next one opens in a window again.
  const again = page.waitForEvent("popup");
  await page.getByTestId("right-panel").locator(".right-view:not([hidden])").getByRole("button", { name: "Move the panel to its own window" }).click();
  const second = await again;
  await expect(second.getByTestId("right-panel")).toBeVisible();
  await second.close();
  await expect(page.getByTestId("right-panel")).toHaveCount(0);
  const third = page.waitForEvent("popup");
  await page.keyboard.press("ControlOrMeta+l");
  const last = await third;
  await expect(last.getByTestId("right-panel")).toBeVisible();

  // The command palette moves it back too.
  const gone = last.waitForEvent("close");
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await page.getByPlaceholder("Type a command…").fill("Move the Panel Back");
  await expect(page.locator(".palette .item.selected")).toContainText("Move the Panel Back into the Main Window");
  await page.keyboard.press("Enter");
  await gone;
  await expect(page.getByTestId("right-panel")).toBeVisible();
});

test("the panel font size sets the text of the Assistant and Learn Lisp panels, and nothing else", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-panel-font");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const size = (selector: string) => page.locator(selector).first().evaluate((e) => getComputedStyle(e).fontSize);
  const palette = async (name: string) => {
    await page.keyboard.press("ControlOrMeta+Shift+P");
    await page.getByPlaceholder("Type a command…").fill(name);
    await expect(page.locator(".palette .item.selected")).toContainText(name);
    await page.keyboard.press("Enter");
  };

  await palette("Toggle AI Assistant");
  expect(await size(".chat-scroll"), "the panels start at 13 px, as before").toBe("13px");
  const header = await size(".right-header .title");
  const editor = await size(".editor-host .cm-content");

  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByTestId("settings");
  await settings.getByRole("button", { name: "Increase panel font size" }).click();
  await settings.getByRole("button", { name: "Increase panel font size" }).click();
  await settings.getByRole("button", { name: "Increase panel font size" }).click();
  await expect(settings.getByText("16 pt")).toBeVisible();
  await settings.getByRole("button", { name: "Done" }).click();
  expect(await size(".chat-scroll"), "the Assistant's text follows").toBe("16px");
  expect(await size(".chat-input textarea"), "and so does its input").toBe("16px");
  expect(await size(".right-header .title"), "the panel's header keeps its size").toBe(header);
  expect(await size(".editor-host .cm-content"), "and so does the editor").toBe(editor);

  await palette("Toggle Learn Lisp");
  await expect(page.getByTestId("learn")).toBeVisible();
  expect(await size(".learn-body"), "the Learn panel's text follows").toBe("16px");
  const dim = page.locator(".learn-body .learn-dim").first();
  const dimSize = parseFloat(await dim.evaluate((e) => getComputedStyle(e).fontSize));
  expect(dimSize, "with its smaller text scaled the same").toBeCloseTo((12 * 16) / 13, 1);
});

test("a breakpoint stops the tests, Run and the REPL, though each loads the file again", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-bp-run");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await replEval(page, '(asdf:load-system "zen-bp-run")');
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^T$/ })).toBeVisible({ timeout: 30_000 });
  const line = await page.locator(".editor-host .cm-line", { hasText: "(format nil" }).boundingBox();
  const gutter = await page.locator(".editor-host .cm-breakpoint-gutter").boundingBox();
  await page.mouse.click(gutter!.x + gutter!.width / 2, line!.y + line!.height / 2);
  await expect(page.locator(".editor-host .cm-breakpoint.bound"), "the breakpoint binds to GREET").toHaveCount(1);
  const stop = page.getByTestId("stepper");

  // The test run loads the file's fasl again before the tests call GREET.
  await page.locator(".panel-tab", { hasText: "Tests" }).click();
  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.press(KEY.test);
  await expect(stop, "the tests stop at the breakpoint").toContainText('Stopped at the breakpoint in greet', { timeout: 30_000 });
  await expect(stop).toContainText('Before (format nil "Hello, ~a!" name)');
  await expect(page.locator(".panel-tab.active"), "and the debugger's tab shows, though the Tests tab was open").toContainText("REPL");
  await expect(page.locator(".frame-row", { hasText: "(run)" }).locator(".where"), "called from the test").toHaveText("tests/main.lisp:8");
  await expect(page.locator(".editor-host .cm-debug-form")).toHaveText('(format nil "Hello, ~a!" name)');
  await page.keyboard.press("F9");
  await expect(stop).toHaveCount(0);
  await expect(page.locator(".repl-buffer"), "and finish once it continues").toContainText("All tests passed.");

  await page.locator(".system", { hasText: "zen-bp-run" }).first().getByRole("button", { name: "Run" }).click();
  await expect(stop, "Run stops there too").toContainText("Breakpoint", { timeout: 30_000 });
  await expect(page.locator(".frame-row .desc", { hasText: /^\(main\)$/ }), "called from MAIN").toBeVisible();
  await page.keyboard.press("F9");
  await expect(stop).toHaveCount(0);

  await replEval(page, '(zen-bp-run:greet "again")');
  await expect(stop, "and so does a call from the REPL").toContainText("Breakpoint");
  await page.keyboard.press("F9");
  await expect(page.locator(".repl-buffer .cm-line", { hasText: '"Hello, again!"' })).toBeVisible();

  // A time limit around the call, as the Lisp course puts on each check, does not end the stop.
  await replEval(page, '(sb-ext:with-timeout 2 (zen-bp-run:greet "later"))');
  await expect(stop).toContainText("Breakpoint");
  await page.waitForTimeout(3000);
  await expect(stop, "still stopped after the time limit").toContainText("Breakpoint");
  await page.keyboard.press("F9");
  await expect(page.locator(".repl-buffer .cm-line", { hasText: '"Hello, later!"' }), "and the call ends as usual").toBeVisible();
});

test("indent guides run under the open paren of each form that spans lines, until Settings turns them off", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-guides");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });

  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("Go");
  await page.keyboard.type("(when t\n(print 1");
  const when = page.locator(".editor-host .cm-line", { hasText: "(when t" });
  const print = page.locator(".editor-host .cm-line", { hasText: "(print 1" });
  await expect(print).toHaveText("  (print 1))");
  await expect(when, "the form's own line has no guide").not.toHaveAttribute("style", /linear-gradient/);
  await expect(print, "the line below has one, in the color of the cursor's form").toHaveAttribute("style", /linear-gradient\(color-mix\(in srgb, var\(--paren-\d\)/);
  const guideX = await print.evaluate((line) => {
    const style = getComputedStyle(line);
    return line.getBoundingClientRect().left + parseFloat(style.paddingLeft) + parseFloat(style.backgroundPositionX);
  });
  const paren = await when.evaluate((line) => {
    const range = document.createRange();
    const text = [...line.querySelectorAll("span")].find((s) => s.textContent === "(")!.firstChild!;
    range.setStart(text, 0);
    range.setEnd(text, 1);
    const r = range.getBoundingClientRect();
    return { left: r.left, right: r.right };
  });
  expect(guideX, "under the open paren").toBeGreaterThan(paren.left);
  expect(guideX).toBeLessThan(paren.right);

  await page.keyboard.press("Escape");
  await page.keyboard.type("o\n(list 2)");
  const list = page.locator(".editor-host .cm-line", { hasText: "(list 2)" });
  await expect(list, "outside the form, no guide").not.toHaveAttribute("style", /linear-gradient/);
  await expect(print, "and the form's guide is plain again").toHaveAttribute("style", /linear-gradient\(var\(--indent-guide\)/);

  const guides = page.getByTestId("settings").getByRole("switch", { name: "Show indent guides under open parentheses" });
  await page.keyboard.press("ControlOrMeta+,");
  await expect(guides, "they are on at first").toBeChecked();
  await guides.uncheck();
  await page.getByTestId("settings").getByRole("button", { name: "Done" }).click();
  await expect(print, "and Settings turns them off").not.toHaveAttribute("style", /linear-gradient/);
});

test("the closing parens parinfer moves are dimmed, when Settings asks and parinfer accepts the text", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-trail");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const trails = page.locator(".editor-host .cm-paren-trail");
  await expect(trails, "nothing is dimmed at first").toHaveCount(0);

  const dim = page.getByTestId("settings").getByRole("switch", { name: "Dim the closing parentheses parinfer moves" });
  await page.keyboard.press("ControlOrMeta+,");
  await dim.check();
  await page.getByTestId("settings").getByRole("button", { name: "Done" }).click();

  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("Go");
  await page.keyboard.type("(when t\n(print 1");
  const print = page.locator(".editor-host .cm-line", { hasText: "(print 1" });
  await expect(print).toHaveText("  (print 1))");
  await expect(print.locator(".cm-paren-trail"), "the cursor's line keeps its parens as they are").toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.type("o");
  await expect(print.locator(".cm-paren-trail"), "they dim once the cursor leaves the line").toHaveText("))");
  await expect(print.locator(".cm-paren-trail .cm-paren-0"), "and keep their depth color").toHaveCount(1);

  await page.keyboard.type('; "');
  await expect(page.locator(".statusbar"), "a lone quote in a comment stops parinfer").toContainText("Quotes must balanced");
  await expect(trails, "so nothing is dimmed").toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.type("u");
  await expect(print.locator(".cm-paren-trail"), "undo brings the dimming back").toHaveText("))");

  await page.keyboard.press("ControlOrMeta+,");
  await dim.uncheck();
  await page.getByTestId("settings").getByRole("button", { name: "Done" }).click();
  await expect(trails, "and Settings turns it off").toHaveCount(0);
});

test("K shows a symbol's documentation in a popup at the cursor", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-k");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const editor = page.locator(".editor-host");
  const tip = editor.locator(".cm-doc-tip");
  await editor.locator(".cm-line", { hasText: "(format nil" }).getByText("format").click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+K");
  await expect(tip, "K shows the doc where the symbol is").toContainText(/destination|control-string/i, { timeout: 10_000 });
  await page.keyboard.press("l");
  await expect(tip, "moving the cursor closes it").toHaveCount(0);
  await page.keyboard.press("Shift+K");
  await expect(tip).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press("Escape");
  await expect(tip, "and so does Escape").toHaveCount(0);
  const hover = editor.locator(".cm-tooltip-hover");
  const defun = editor.locator(".cm-line", { hasText: "(defun greet" }).getByText("defun");
  await defun.hover();
  await expect(hover, "the mouse shows a doc").toBeVisible({ timeout: 10_000 });
  const [word, box] = [await defun.boundingBox(), await hover.boundingBox()];
  expect(Math.abs(box!.x - (word!.x + word!.width)), "the box starts at the word's end").toBeLessThan(3);
  await page.keyboard.press("Shift+K");
  await expect(tip).toBeVisible({ timeout: 10_000 });
  await expect(hover, "K's doc replaces the mouse's").toHaveCount(0);
  await page.mouse.move(0, 0);
  await defun.hover();
  await page.waitForTimeout(1500);
  await expect(hover, "the mouse shows no second doc while K's shows").toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".statusbar .mode")).toHaveText("normal");
  await expect(editor.locator(".cm-content"), "nothing is added to the code").not.toContainText("Lambda-list");
});

test("F2 on a global function renames it across the project after a preview", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-rn");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  await page.locator(".system").first().getByRole("button", { name: "Load" }).click();
  await expect(page.getByText("load zen-rn: done")).toBeVisible({ timeout: 60_000 });
  const root = join(parent, "zen-rn");
  // The same name in another package is a different function.
  writeFileSync(join(root, "src/other.lisp"), "(in-package #:cl-user)\n\n(defun greet () :other)\n");

  await page.getByRole("button", { name: "Files" }).click();
  await page.getByTestId("file-tree").getByText("src").click();
  await page.getByTestId("file-tree").getByText("main.lisp").click();
  await page.locator(".editor-host .cm-line", { hasText: "(defun greet (name)" }).getByText("greet").click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("F2");
  const box = page.locator(".cm-rename input");
  await expect(box).toHaveValue("greet");
  await box.fill("main");
  await box.press("Enter");
  await expect(page.locator(".cm-rename-error"), "a name the package already defines is refused").toContainText("already names a function in ZEN-RN");
  await box.fill("welcome");
  await box.press("Enter");

  const plan = page.getByTestId("rename-plan");
  await expect(plan).toContainText("Rename ZEN-RN::GREET to welcome");
  await expect(plan.locator(".rename-spot"), "the export, the definition, the call and the test").toHaveCount(4);
  await expect(plan, "the CL-USER function of the same name is left out").not.toContainText("other.lisp");
  await plan.getByRole("button", { name: "Rename 4 in 3 files" }).click();
  await expect(page.getByTestId("flash")).toContainText("Renamed ZEN-RN::GREET to welcome in 4 places in 3 files");
  await expect(plan).toBeHidden();

  expect(readFileSync(join(root, "src/package.lisp"), "utf8")).toContain("(:export #:main #:welcome)");
  expect(readFileSync(join(root, "src/main.lisp"), "utf8")).toContain("(defun welcome (name)");
  expect(readFileSync(join(root, "src/main.lisp"), "utf8")).toContain('(write-line (welcome "world"))');
  expect(readFileSync(join(root, "tests/main.lisp"), "utf8")).toContain('(zen-rn:welcome "Lisp")');
  expect(readFileSync(join(root, "src/other.lisp"), "utf8")).toContain("(defun greet ()");
  await expect(page.locator(".editor-host .cm-content"), "the open file shows the rename").toContainText("(defun welcome (name)");
});

test("a Markdown file previews rendered, without running HTML it holds", async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("zen-md");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  writeFileSync(
    join(parent, "zen-md/README.md"),
    "# zen-md\n\nSee [the main file](src/main.lisp).\n\n| Key | Does |\n| --- | --- |\n| ⌘B | compile |\n\n```lisp\n(greet \"world\")\n```\n\n<script>window.mdRan = true</script>\n\n![diagram](docs/diagram.png)\n",
  );
  await page.getByRole("button", { name: "Files" }).click();
  await page.getByTestId("file-tree").getByText("README.md").click();
  await page.getByRole("button", { name: "Preview" }).click();
  const preview = page.getByTestId("markdown-preview");
  await expect(preview.locator("h1")).toHaveText("zen-md");
  await expect(preview.locator("table td").first()).toHaveText("⌘B");
  await expect(preview.locator("pre code")).toContainText('(greet "world")');
  await expect(preview, "HTML in the file shows as text").toContainText("<script>window.mdRan = true</script>");
  expect(await page.evaluate(() => (window as unknown as { mdRan?: boolean }).mdRan), "and does not run").toBeUndefined();
  await expect(preview.locator(".md-image"), "a local image shows its description").toHaveText("diagram");
  await shots(page, "35-markdown-preview");

  await page.keyboard.press("ControlOrMeta+Shift+V");
  await expect(preview, "⇧⌘V shows the text again").toHaveCount(0);
  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("ggA, edited");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+Shift+V");
  await expect(preview.locator("h1"), "the preview follows unsaved edits").toHaveText("zen-md, edited");
  await preview.getByRole("link", { name: "the main file" }).click();
  await expect(page.locator(".tab.active"), "a link to a project file opens it").toHaveText(/main\.lisp/);
});

test("settings saved when ZParen was ZenLisp carry over", async ({ page }) => {
  await fresh(page);
  await page.evaluate(() => {
    localStorage.removeItem("zparen.settings");
    localStorage.setItem("zenlisp.settings", JSON.stringify({ fontSize: 17 }));
  });
  await page.reload();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--editor-font-size"))).toBe("17px");
  expect(await page.evaluate(() => localStorage.getItem("zenlisp.settings"))).toBeNull();
});

const chezInstalled = [...(process.env.PATH ?? "").split(":"), "/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin"].some(
  (d) => d && (existsSync(join(d, "chez")) || existsSync(join(d, "scheme"))),
);

test("a new Chez Scheme project runs Chez, debugs an error, and shows only what Chez supports", async ({ page }) => {
  test.skip(!chezInstalled, "Chez Scheme is not installed");
  // ZPAREN_SHOTS names a folder for the screenshots the plan asks for; normal runs write none.
  const save = async (name: string) => process.env.ZPAREN_SHOTS && (await page.screenshot({ path: join(process.env.ZPAREN_SHOTS, name) }));
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("chez-zen");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("radio", { name: "Chez Scheme" }).click();
  await expect(page.getByRole("radiogroup", { name: "Dependencies" }), "Chez has no dependency manager to choose").toHaveCount(0);
  const opened = Date.now();
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  console.log(`Chez project open to ready REPL: ${Date.now() - opened} ms`);
  await expect(page.locator(".tab.active")).toHaveText(/main\.ss/);
  await expect(page.locator(".editor-host")).toContainText("(import (rnrs) (chez-zen))");
  await expect(page.locator(".titlebar .prompt-name"), "the prompt's name shows in place of the package pop-up").toHaveText("chez");
  await expect(page.locator(".titlebar select")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as unknown as { zenRepl: { state: { doc: { toString(): string } } } }).zenRepl.state.doc.toString()), {
    message: "the REPL's prompt names Chez, not a package",
  }).toMatch(/chez> $/);
  await save("chez-new.png");

  await page.locator(".editor-host .cm-line", { hasText: "(newline)" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("Go");
  await page.keyboard.type("(define (twice x) (* 2 x");
  await page.keyboard.press("Escape");
  await page.keyboard.type(",e");
  await expect(page.locator(".editor-host .cm-inline-result").last(), "evaluating a definition shows its name").toHaveText("⇒ twice");
  await page.locator(".editor-host .cm-line", { hasText: "(newline)" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type(",e");
  await expect(page.locator(".editor-host .cm-inline-result").first(), "a form with no value says so").toHaveText("⇒ ; No value");
  await save("chez-inline.png");

  await replEval(page, "(define (f x) (car x))");
  await replEval(page, "(f 5)");
  const dbg = page.getByTestId("debugger");
  await expect(dbg.locator(".frame-row", { hasText: "(f 5)" }), "the call that failed is a frame").toBeVisible();
  await expect(dbg.locator(".restarts .restart"), "Abort is the one way on").toHaveCount(1);
  await save("chez-debug.png");
  await dbg.locator(".restarts .restart", { hasText: "ABORT" }).click();
  await expect(dbg).toHaveCount(0);
  await replEval(page, "(+ 1 2)");
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^3$/ }), "the REPL answers again after Abort").toBeVisible();

  await expect(page.locator(".sidebar-modes button")).toHaveText(["Files", "Search"]);
  await expect(page.locator(".sidebar .section-header", { hasText: "Systems" })).toHaveCount(0);
  await expect(page.locator(".panel-tab")).toHaveText([/^REPL/, /^Problems/, /^Output/]);
  await expect(page.locator(".titlebar").getByTitle(/^Inspector/)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+P");
  const input = page.getByPlaceholder("Type a command…");
  for (const label of ["Show Packages", "Rescan Systems", "Install Dependencies", "New REPL in Its Own Thread", "Toggle Inspector", "Show Traced Calls", "Start Profiling Every Thread", "Toggle Learn Lisp"]) {
    await input.fill(label);
    await expect(page.locator(".palette .item .label", { hasText: label }), `the palette has no ${label}`).toHaveCount(0);
  }
  await input.fill("");
  await expect(page.locator(".palette .item .label", { hasText: "Restart Lisp" })).toBeVisible();
  await save("chez-ui.png");
  await page.keyboard.press("Escape");
  await expect(page.locator(".repl-buffer"), "no request Chez cannot answer was sent").not.toContainText("unsupported");
});

const racketInstalled = [...(process.env.PATH ?? "").split(":"), "/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin"].some((d) => d && existsSync(join(d, "racket")));

test("a new Racket project runs its module, calls a private function from the REPL, and debugs an error", async ({ page }) => {
  test.skip(!racketInstalled, "Racket is not installed");
  const save = async (name: string) => process.env.ZPAREN_SHOTS && (await page.screenshot({ path: join(process.env.ZPAREN_SHOTS, name) }));
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("racket-zen");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("radio", { name: "Racket" }).click();
  await expect(page.getByRole("radiogroup", { name: "Dependencies" }), "Racket has no dependency manager to choose").toHaveCount(0);
  const opened = Date.now();
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  console.log(`Racket project open to ready REPL: ${Date.now() - opened} ms`);
  await expect(page.locator(".tab.active")).toHaveText(/main\.rkt/);
  await expect(page.locator(".titlebar .prompt-name")).toHaveText("racket");

  await page.locator(".editor-host .cm-line", { hasText: "#lang racket/base" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("cc#lang ");
  const completions = page.locator(".cm-tooltip-autocomplete");
  await expect(completions, "#lang offers the languages Racket can read").toContainText("racket/base");
  await expect(completions).toContainText("info");
  await page.keyboard.type("racket/b");
  await expect(completions.locator("li[aria-selected]")).toContainText("racket/base");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(page.locator(".editor-host .cm-line").first()).toHaveText("#lang racket/base");

  await page.locator(".editor-host .cm-line", { hasText: "(define (greet name)" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.type("Go");
  await page.keyboard.type("(define (secret n) (* n 7");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+b");
  await expect(page.locator(".repl-buffer"), "loading the module runs its main submodule").toContainText("Hello, world!");
  const replText = () => page.evaluate(() => (window as unknown as { zenRepl: { state: { doc: { toString(): string } } } }).zenRepl.state.doc.toString());
  await expect.poll(replText, { message: "the prompt names the module the REPL is in" }).toMatch(/\nmain\.rkt> $/);
  await expect(page.locator(".titlebar .prompt-name")).toHaveText("main.rkt");
  await replEval(page, "(secret 6)");
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^42$/ }), "the REPL is in the module, so a private function answers").toBeVisible();
  await save("racket-eval.png");

  await replEval(page, "(car 5)");
  const dbg = page.getByTestId("debugger");
  await expect(dbg, "the debugger shows Racket's message").toContainText("car: contract violation");
  await expect(dbg.locator(".restarts .restart"), "Abort is the one way on").toHaveCount(1);
  await save("racket-error.png");
  await dbg.locator(".restarts .restart", { hasText: "ABORT" }).click();
  await expect(dbg).toHaveCount(0);
  await replEval(page, "(+ 1 2)");
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^3$/ }), "the REPL answers again after Abort").toBeVisible();

  await page.getByTestId("file-tree").getByText("tests").click();
  await page.getByTestId("file-tree").getByText("main-test.rkt").click();
  await expect(page.locator(".tab.active")).toHaveText(/main-test\.rkt/);
  await page.locator(".editor-host .cm-line", { hasText: "(check-equal?" }).click();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator(".editor-host .cm-inline-result"), "the module+ form runs its tests in the module").toHaveText("⇒ ; No value");
  await expect(dbg, "module+ evaluated alone is not an error").toHaveCount(0);
  await expect.poll(replText, { message: "loading the test module moves the REPL into it" }).toMatch(/tests\/main-test\.rkt> $/);
  await replEval(page, '(require "../main.rkt") (greet "REPL")');
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^"Hello, REPL!"$/ }), "a relative path in the REPL is from the module's folder").toBeVisible();
  await expect(page.locator(".repl-buffer"), "no request Racket cannot answer was sent").not.toContainText("unsupported");
});

test("a Racket package lists the packages its info.rkt names and runs its test submodules", async ({ page }) => {
  test.skip(!racketInstalled, "Racket is not installed");
  const save = async (name: string) => process.env.ZPAREN_SHOTS && (await page.screenshot({ path: join(process.env.ZPAREN_SHOTS, name) }));
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("racket-pkg");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("radio", { name: "Racket" }).click();
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const root = join(parent, "racket-pkg");
  writeFileSync(join(root, "info.rkt"), `#lang info\n(define collection "racket-pkg")\n(define deps '("base"))\n(define build-deps '("rackunit-lib" "zparen-no-such-package"))\n`);
  writeFileSync(
    join(root, "main.rkt"),
    `#lang racket/base\n(provide greet)\n(define (greet name) (string-append "Hello, " name "!"))\n(module+ test\n  (require rackunit)\n  (test-case "greets" (check-equal? (greet "Racket") "Hello, Racket!"))\n  (test-case "greets plainly" (check-equal? (greet "Racket") "Hello, Racket")))\n`,
  );

  await page.locator(".sidebar-modes").getByRole("button", { name: "Packages" }).click();
  await page.getByTestId("packages").getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByTestId("dep-rackunit-lib"), "an installed package says where it comes from").toContainText("raco pkg");
  await expect(page.getByTestId("dep-zparen-no-such-package"), "a package Racket lacks says so").toContainText("not installed");
  await expect(page.getByTestId("packages").getByRole("button", { name: "Install" })).toBeEnabled();
  await save("racket-deps.png");

  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.press(KEY.test);
  const tests = page.getByTestId("tests");
  await expect(tests.locator(".summary"), "the new package's own test passes beside main.rkt's").toContainText("2 passed1 failed", { timeout: 60_000 });
  await expect(tests.locator(".test-row.suite .name")).toHaveText(["main.rkt", "tests/main-test.rkt"]);
  await save("racket-tests.png");
  await page.locator(".panel-tab", { hasText: "REPL" }).click();
  await expect(page.locator(".repl-buffer"), "no request Racket cannot answer was sent").not.toContainText("unsupported");
});

test("a Racket package adds and removes packages in info.rkt and shows what each needs as a tree", async ({ page }) => {
  test.skip(!racketInstalled, "Racket is not installed");
  const save = async (name: string) => process.env.ZPAREN_SHOTS && (await page.screenshot({ path: join(process.env.ZPAREN_SHOTS, name) }));
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("racket-add");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("radio", { name: "Racket" }).click();
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const info = join(parent, "racket-add", "info.rkt");
  const packages = page.getByTestId("packages");
  await page.locator(".sidebar-modes").getByRole("button", { name: "Packages" }).click();
  await expect(page.getByTestId("dep-rackunit-lib")).toBeVisible();
  const racket = (args: string[]) => execFileSync("/bin/sh", ["-c", 'PATH="$PATH:/opt/homebrew/bin:/usr/local/bin" racket "$@"', "racket", ...args]).toString().trim();
  const version = racket(["-e", "(display (version))"]);
  await expect(packages.getByTestId("runtime-version"), "the panel names the Racket running").toHaveText(`Racket ${version}`);
  await expect(page.getByTestId("dep-base").locator(".pkg-version"), "an installed package shows its own version").toHaveText(version);
  const catalogs = racket(["-l", "racket/base", "-l", "pkg/lib", "-e", "(for-each displayln (pkg-config-catalogs))"]).split("\n");
  const other = catalogs.some((c) => /\/releases\/([^/]+)\/catalog\/?$/.exec(c)?.[1] !== undefined && !c.includes(`/releases/${version}/`));
  await expect(packages.getByTestId("catalog-warning"), "the panel warns only when Racket's settings name another release's catalog").toHaveCount(other ? 1 : 0);
  await save("racket-packages.png");

  await page.getByTestId("dep-rackunit-lib").hover();
  await page.getByTestId("dep-rackunit-lib").getByTitle("Remove rackunit-lib").click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByTestId("dep-rackunit-lib")).toHaveCount(0);
  expect(readFileSync(info, "utf8"), "the rest of info.rkt stays as written").toContain(`(define build-deps '())\n(define pkg-desc`);

  await packages.getByRole("button", { name: "Add" }).click();
  const picker = page.getByRole("dialog", { name: "Add a package to info.rkt" });
  await picker.getByLabel("List").selectOption("build-deps");
  await picker.getByPlaceholder("Search the Racket package catalog…").fill("rackunit-li");
  const results = picker.getByTestId("package-results");
  await expect(results.locator(".item", { hasText: "rackunit-lib" }).or(results.getByText("cannot be reached"))).toBeVisible({ timeout: 60_000 });
  test.skip(await results.getByText("cannot be reached").isVisible(), "the Racket package catalog cannot be reached");
  await save("racket-add.png");
  await results.locator(".item", { hasText: /^rackunit-lib/ }).first().dispatchEvent("mousedown");
  await expect(page.getByTestId("dep-rackunit-lib"), "the package is back, and installed").toContainText("raco pkg", { timeout: 60_000 });
  expect(readFileSync(info, "utf8")).toContain(`(define build-deps '("rackunit-lib"))`);

  await packages.getByRole("button", { name: /Show the tree/ }).click();
  const tree = page.getByTestId("dependency-tree");
  await expect(tree.getByTestId("tree-rackunit-lib").locator(".pkg-name").first()).toHaveText("rackunit-lib");
  await expect(tree.getByTestId("tree-rackunit-lib").getByTestId("tree-testing-util-lib"), "a package opens to what it needs").toBeVisible();
  await expect(tree.getByTestId("tree-rackunit-lib").getByTestId("tree-base").getByText("shown above"), "base shows in full once").toBeVisible();
  await save("racket-tree.png");
});

test("the Docs panel searches a Racket project's names and shows their pages in the Racket docs", async ({ page }) => {
  test.skip(!racketInstalled, "Racket is not installed");
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("racket-docs");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("radio", { name: "Racket" }).click();
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const editor = page.locator(".editor-host");
  const docs = page.getByTestId("docs");

  await editor.locator(".cm-line", { hasText: "(string-append" }).getByText("string-append").click();
  await page.keyboard.press("ControlOrMeta+Shift+D");
  await expect(docs.getByTestId("docs-symbol")).toHaveText("string-append");
  await expect(docs.locator(".docs-arglist")).toContainText("(string-append");
  const manual = docs.getByTestId("scheme-manual");
  await expect(manual.or(docs.getByText("The Racket docs cannot be reached")), "the page shows, or the panel says why not").toBeVisible({ timeout: 60_000 });
  if (await manual.isVisible()) {
    await expect(manual).toHaveAttribute("src", /^https:\/\/docs\.racket-lang\.org\/reference\/strings\.html#/);
    await docs.getByRole("tab", { name: "Description" }).click();
    await expect(docs.locator(".docs-text")).toContainText("string-append is a procedure.");
  }

  await editor.locator(".cm-content").click();
  await page.keyboard.press(KEY.compileFile);
  await expect(page.locator(".titlebar .prompt-name")).toHaveText("main.rkt", { timeout: 60_000 });
  await docs.getByPlaceholder("Search names").fill("gree");
  await docs.getByTestId("apropos").locator("li", { hasText: "greet" }).click();
  await expect(docs.getByTestId("docs-symbol")).toHaveText("greet");
  await expect(docs.locator(".docs-text"), "the project's own function has a description and no page").toContainText("greet is a procedure.");
  await expect(manual).toHaveCount(0);
});

test("a Chez project imports a library from its src folder", async ({ page }) => {
  test.skip(!chezInstalled, "Chez Scheme is not installed");
  const save = async (name: string) => process.env.ZPAREN_SHOTS && (await page.screenshot({ path: join(process.env.ZPAREN_SHOTS, name) }));
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("chez-src");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("radio", { name: "Chez Scheme" }).click();
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
  const root = join(parent, "chez-src");
  writeFileSync(join(root, "src/shapes.sls"), "(library (shapes)\n  (export area)\n  (import (rnrs))\n\n  (define (area w h)\n    (* w h)))\n");
  writeFileSync(join(root, "main.ss"), "(import (rnrs) (shapes))\n\n(display (area 6 7))\n(newline)\n");
  await expect(page.locator(".editor-host"), "the clean buffer follows the file").toContainText("(area 6 7)");
  await page.locator(".editor-host .cm-content").click();
  await page.keyboard.press("ControlOrMeta+b");
  await expect(page.locator(".repl-buffer"), "main.ss imports (shapes) from src/ and runs it").toContainText("42");
  await replEval(page, "(area 2 3)");
  await expect(page.locator(".repl-buffer .cm-line", { hasText: /^6$/ })).toBeVisible();
  await save("chez-src.png");

  writeFileSync(join(root, "broken.ss"), "(define (f) #\\bogus)\n");
  await page.getByTestId("file-tree").getByText("broken.ss").click();
  await expect(page.locator(".editor-host .cm-lintRange-error"), "Chez's read error marks the file as you type").toHaveCount(1);
});

for (const scheme of [
  {
    name: "Chez Scheme",
    file: "main.ss",
    installed: chezInstalled,
    code: "(import (rnrs))\n\n(define-syntax swap!\n  (syntax-rules ()\n    [(_ a b) (let ([t a]) (set! a b) (set! b t))]))\n\n(define (f x y)\n  (when (> x 0)\n    (swap! x y))\n  (list x y))\n",
    when: "(if (> x 0) (begin (swap! x y)))",
    swap: "(let ([t x]) (set! x y) (set! y t))",
  },
  {
    name: "Racket",
    file: "main.rkt",
    installed: racketInstalled,
    code: "#lang racket/base\n\n(define-syntax-rule (swap! a b)\n  (let ([t a]) (set! a b) (set! b t)))\n\n(define (f x y)\n  (when (> x 0)\n    (swap! x y))\n  (list x y))\n",
    when: "(if (> x 0) (let-values () (swap! x y)) (void))",
    swap: "(let ((t x)) (set! x y) (set! y t))",
  },
]) {
  test(`a ${scheme.name} file steps into a macro and a macro inside its expansion`, async ({ page }) => {
    test.skip(!scheme.installed, `${scheme.name} is not installed`);
    const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
    await fresh(page);
    await page.getByRole("button", { name: "New Project" }).click();
    await page.getByPlaceholder("my-app").fill("step-zen");
    await page.getByPlaceholder("/Users/you/projects").fill(parent);
    await page.getByRole("radio", { name: scheme.name }).click();
    await page.getByRole("button", { name: "Create" }).click();
    await expect(page.locator(".dot.ready")).toBeVisible({ timeout: 60_000 });
    writeFileSync(join(parent, "step-zen", scheme.file), scheme.code);
    const editor = page.locator(".editor-host");
    await expect(editor, "the clean buffer follows the file").toContainText("(swap! x y))");
    await editor.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+b");

    await page.keyboard.press("Escape");
    await editor.locator(".cm-line", { hasText: "(when (> x 0)" }).getByText("> x 0").click();
    await page.keyboard.press("ControlOrMeta+Shift+M");
    const step = editor.locator(".cm-macrostep");
    const body = step.locator(".cm-macrostep-body");
    await expect(body, "the step goes out from (> x 0) to the when around it").toHaveText(scheme.when);
    await step.locator(".cm-macro", { hasText: "swap!" }).click();
    await expect(body, "swap! expands in place").toContainText(scheme.swap);
    await shots(page, `macrostep-${scheme.file}`);
    await step.getByRole("button", { name: "Step back" }).click();
    await expect(body).toHaveText(scheme.when);
  });
}

test("a wrong Racket path in Settings shows what to install and where to set it", async ({ page }) => {
  test.skip(!racketInstalled, "Racket is not installed");
  const save = async (name: string) => process.env.ZPAREN_SHOTS && (await page.screenshot({ path: join(process.env.ZPAREN_SHOTS, name) }));
  const parent = mkdtempSync(join(tmpdir(), "zparen-e2e-"));
  await fresh(page);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByTestId("settings");
  await settings.getByRole("button", { name: "Lisp", exact: true }).click();
  await expect(settings, "the paths found on start show as hints").toContainText(/Using \/\S+racket\./);
  const path = settings.getByRole("textbox", { name: "Racket program" });
  await path.fill("/nonexistent/racket");
  await path.blur();
  await expect(settings).toContainText("No racket found. Install it with brew install minimal-racket, or choose the program.");
  await save("racket-settings.png");
  await settings.getByRole("button", { name: "Done" }).click();

  await page.getByRole("button", { name: "New Project" }).click();
  await page.getByPlaceholder("my-app").fill("racket-missing");
  await page.getByPlaceholder("/Users/you/projects").fill(parent);
  await page.getByRole("radio", { name: "Racket" }).click();
  await page.getByRole("button", { name: "Create" }).click();
  const banner = page.getByTestId("session-banner");
  await expect(banner).toContainText("Racket did not start.");
  await expect(banner).toContainText("Racket was not found at /nonexistent/racket. Install it with brew install minimal-racket, or set its path in Settings ▸ Lisp.");
  await expect(page.locator(".status-pill")).toHaveText("Racket failed to start");
  await save("racket-missing.png");

  await page.keyboard.press("ControlOrMeta+,");
  await settings.getByRole("button", { name: "Lisp", exact: true }).click();
  await path.fill("");
  await path.blur();
  await expect(settings).toContainText(/Using \/\S+racket\./);
  await settings.getByRole("button", { name: "Done" }).click();
  await page.locator(".status-pill").click();
  await expect(page.locator(".status-pill"), "an empty path finds Racket again").toHaveText("Racket running");
});
