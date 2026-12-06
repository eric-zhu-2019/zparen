// What a language's reader does with the characters that Lisps read differently.

export type Syntax = {
  /** [ ] open and close lists, as in Scheme and Racket. */
  squareBrackets: boolean;
  /** #; comments out the next datum. */
  datumComments: boolean;
  /** #+feature and #-feature read the next form only on some implementations. */
  featureExpressions: boolean;
  /** Reads names in upper case unless escaped, as Common Lisp does. */
  foldCase: boolean;
};

export const COMMON_LISP: Syntax = { squareBrackets: false, datumComments: false, featureExpressions: true, foldCase: true };
