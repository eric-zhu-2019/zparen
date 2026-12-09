// Shows the symbol lambda as λ, as Emacs's prettify-symbols-mode does. The text
// keeps lambda, so it saves, copies and compiles as typed. A lambda the cursor
// touches shows as typed, so it can be edited.

import { syntaxTree } from "@codemirror/language";
import { type EditorState, Prec, RangeSetBuilder, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { Tree } from "@lezer/common";
import { useSettings } from "../settings";

// A mark, not a widget that replaces the text: the syntax and semantic color
// spans wrap a mark, so λ takes the color lambda has. CSS hides the text and
// draws λ before it.
const LAMBDA = Decoration.mark({ class: "cm-lambda" });

/** Where each lambda symbol is in `from`..`to`. Strings, comments and longer symbols such as lambda-list are left out. */
export function lambdaSymbols(tree: Tree, doc: Text, from = 0, to = tree.length): [number, number][] {
  const out: [number, number][] = [];
  tree.iterate({
    from,
    to,
    enter: (n) => {
      if (n.to - n.from === 6 && (n.name === "Symbol" || n.name === "Special") && doc.sliceString(n.from, n.to).toLowerCase() === "lambda") {
        out.push([n.from, n.to]);
      }
    },
  });
  return out;
}

const touched = (state: EditorState, from: number, to: number) => state.selection.ranges.some((r) => r.to >= from && r.from <= to);

class Lambdas {
  decorations: DecorationSet;
  private readonly unsubscribe: () => void;

  constructor(readonly view: EditorView) {
    this.decorations = this.build();
    this.unsubscribe = useSettings.subscribe((s, prev) => {
      if (s.showLambda === prev.showLambda) return;
      this.decorations = this.build();
      view.dispatch({});
    });
  }

  update(u: ViewUpdate) {
    if (u.docChanged || u.viewportChanged || u.selectionSet || syntaxTree(u.state) !== syntaxTree(u.startState)) this.decorations = this.build();
  }

  destroy() {
    this.unsubscribe();
  }

  private build(): DecorationSet {
    if (!useSettings.getState().showLambda) return Decoration.none;
    const { state } = this.view;
    const tree = syntaxTree(state);
    const b = new RangeSetBuilder<Decoration>();
    let last = -1;
    for (const { from, to } of this.view.visibleRanges) {
      for (const [a, z] of lambdaSymbols(tree, state.doc, from, to)) {
        if (a < last || touched(state, a, z)) continue;
        b.add(a, z, LAMBDA);
        last = z;
      }
    }
    return b.finish();
  }
}

// Highest, so the mark is inside the color spans, not around them.
export const showLambda = Prec.highest(ViewPlugin.fromClass(Lambdas, { decorations: (v) => v.decorations }));
