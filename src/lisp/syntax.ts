// What a language's reader does with the characters that Lisps read differently.

export type SyntaxName = "common-lisp" | "scheme" | "racket";

export type Syntax = {
  /** The key of this syntax's tables of special forms and indentation. */
  name: SyntaxName;
  /** [ ] open and close lists, as in Scheme and Racket. */
  squareBrackets: boolean;
  /** #; comments out the next datum. */
  datumComments: boolean;
  /** #+feature and #-feature read the next form only on some implementations. */
  featureExpressions: boolean;
  /** #' #` #, and #,@ quote syntax, as ' ` , and ,@ quote data. */
  syntaxQuotes: boolean;
  /** Reads names in upper case unless escaped, as Common Lisp does. */
  foldCase: boolean;
};

export const COMMON_LISP: Syntax = { name: "common-lisp", squareBrackets: false, datumComments: false, featureExpressions: true, syntaxQuotes: false, foldCase: true };

const SCHEME_READER = { squareBrackets: true, datumComments: true, featureExpressions: false, syntaxQuotes: true, foldCase: false };

export const SCHEME: Syntax = { name: "scheme", ...SCHEME_READER };

export const RACKET: Syntax = { name: "racket", ...SCHEME_READER };
