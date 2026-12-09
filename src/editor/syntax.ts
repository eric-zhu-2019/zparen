import { type EditorState, Facet } from "@codemirror/state";
import { COMMON_LISP, type Syntax } from "../lisp/syntax";

/** The reader syntax of the editor's file. Common Lisp when no extension sets one. */
export const editorSyntax = Facet.define<Syntax, Syntax>({ combine: (values) => values[0] ?? COMMON_LISP });

export function syntaxOf(state: EditorState): Syntax {
  return state.facet(editorSyntax);
}
