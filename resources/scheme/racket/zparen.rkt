#lang racket/base
;; ZParen's Racket server. It speaks the subset of the Swank protocol in
;; docs/multi-language.md on stdin and stdout, so the IDE talks to Racket as it
;; talks to SBCL. Run it as: racket zparen.rkt

(require racket/list racket/string racket/pretty racket/path)

;;; Messages: a 6-digit hex count of UTF-8 bytes, then one s-expression.

(define protocol-in (current-input-port))
(define protocol-out (current-output-port))
(define server-err (current-error-port))

;; The next message, or eof once the IDE closes stdin.
(define (recv)
  (define head (read-bytes 6 protocol-in))
  (define n (and (bytes? head) (= (bytes-length head) 6) (string->number (bytes->string/utf-8 head #\?) 16)))
  (define body (and n (read-bytes n protocol-in)))
  (if (and (bytes? body) (= (bytes-length body) n))
      (parameterize ([read-accept-reader #f] [read-accept-lang #f])
        (read (open-input-bytes body)))
      eof))

;; Swank's reader is Common Lisp's: nil is the empty list and false, t is true,
;; and a string escapes only " and \.
(define (put-sexp x p)
  (cond
    [(or (null? x) (eq? x #f)) (write-string "nil" p)]
    [(eq? x #t) (write-string "t" p)]
    [(string? x)
     (write-char #\" p)
     (for ([c (in-string x)])
       (when (memv c '(#\" #\\)) (write-char #\\ p))
       (write-char c p))
     (write-char #\" p)]
    [(symbol? x) (write-string (symbol->string x) p)]
    [(exact-integer? x) (write-string (number->string x) p)]
    [(real? x) (write-string (number->string (exact->inexact x)) p)]
    [(list? x)
     (write-char #\( p)
     (for ([e (in-list x)] [i (in-naturals)])
       (unless (zero? i) (write-char #\space p))
       (put-sexp e p))
     (write-char #\) p)]
    [else (put-sexp (printed x) p)]))

(define send-lock (make-semaphore 1))

(define (send msg)
  (define o (open-output-bytes))
  (put-sexp msg o)
  (define bs (get-output-bytes o))
  (define n (bytes-length bs))
  (when (> n #xFFFFFF)
    (error 'send "the message is ~a bytes, more than the ~a that Swank allows" n #xFFFFFF))
  (define hex (number->string n 16))
  ;; A break in the middle of a message would leave the stream unreadable.
  (parameterize-break #f
    (call-with-semaphore send-lock
      (lambda ()
        (write-string (string-append (make-string (- 6 (string-length hex)) #\0) hex) protocol-out)
        (write-bytes bs protocol-out)
        (flush-output protocol-out)))))

(define (printed x) (parameterize ([print-graph #f]) (format "~v" x)))
(define (written x) (format "~s" x))

;;; Output. What the user's code prints goes to the REPL as :write-string, in
;;; chunks of whole UTF-8 characters.

(define pending #"")
(define pending-lock (make-semaphore 1))

(define (complete-prefix bs)
  (let loop ([k (bytes-length bs)])
    (cond [(zero? k) 0]
          [(bytes-utf-8-length bs #f 0 k) k]
          [(< (- (bytes-length bs) k) 3) (loop (sub1 k))]
          [else (bytes-length bs)])))

(define (drain!)
  (define k (complete-prefix pending))
  (define out (subbytes pending 0 k))
  (set! pending (subbytes pending k))
  (unless (zero? (bytes-length out))
    (send (list ':write-string (bytes->string/utf-8 out #\?)))))

(define user-out
  (make-output-port 'zparen always-evt
    (lambda (bs start end non-block? breakable?)
      (call-with-semaphore pending-lock
        (lambda ()
          (set! pending (bytes-append pending (subbytes bs start end)))
          (when (or (= start end) (>= (bytes-length pending) 4096)) (drain!))))
      (- end start))
    void))

(define (flush-user-output) (flush-output user-out))

;;; Namespaces. The REPL evaluates in the module that was loaded last, or in
;;; racket/base before any. A file's forms evaluate in that file's module.

;; Modules loaded after this can have their definitions changed from the editor.
(compile-enforce-module-constants #f)

;; The namespace this server started in, where it loads libraries it shares with user code.
(define server-ns (current-namespace))

;; Loads a module through the compilation manager, so a module that did not
;; change loads from its compiled/ folder next time. A manager works only in the
;; namespace it was made in, so each fresh namespace gets its own.
(define (call-with-compilation-manager thunk)
  (define make-handler (dynamic-require 'compiler/cm 'make-compilation-manager-load/use-compiled-handler))
  (parameterize ([current-load/use-compiled (make-handler)])
    (thunk)))

(define repl-ns (make-base-namespace))
(define module-namespaces (make-hash))
(define current-ns (make-parameter repl-ns))

(define (module-file? path)
  (and (file-exists? path)
       (let ([head (call-with-input-file path (lambda (in) (read-string 4096 in)))])
         (and (string? head) (regexp-match? #rx"^(?:[ \t\r\n]|;[^\n]*\n)*(?:#lang |#!|\\(module )" head)))))

(define (module-path-key path) (path->string (simplify-path (path->complete-path path))))

;; Runs the module in PATH in a fresh namespace, so its changes since the last
;; load take effect, and makes it the REPL's module. Only Load File runs the
;; main submodule, which can start a program that does not return.
(define (run-module path #:main? [main? #t])
  (define p (simplify-path (path->complete-path path)))
  (define ns (make-base-namespace))
  (parameterize ([current-namespace ns]
                 [current-load-relative-directory (let-values ([(dir name _) (split-path p)]) dir)])
    (call-with-compilation-manager
     (lambda ()
       (dynamic-require p #f)
       (when (and main? (module-declared? `(submod ,p main) #t)) (dynamic-require `(submod ,p main) #f))))
    (let ([mns (module->namespace p)])
      (hash-set! module-namespaces (module-path-key p) mns)
      (set! repl-ns mns)
      ;; The module's path is the REPL's package. The prompt shows it, and the
      ;; REPL's requests send it back, so they run in this module.
      (send (list ':new-package (module-path-key p) (module-path-key p)))
      mns)))

;; The namespace a request runs in. PKG is the buffer's file for a Racket file.
;; Only evaluation loads a module that is not loaded yet.
(define (namespace-for pkg load?)
  (define key (and (string? pkg) (regexp-match? #rx"[.]rkt$" pkg) (module-path-key pkg)))
  (cond [(not key) repl-ns]
        [(hash-ref module-namespaces key #f)]
        [(and load? (module-file? key)) (index-module-file key) (run-module key #:main? #f)]
        [else repl-ns]))

;;; Reading and evaluating source text.

;; Where each definition was read from: name -> list of (file-or-buffer offset).
(define definitions (make-hasheq))
;; The formals each user definition was written with: name -> formals.
(define formals-of (make-hasheq))

(define (defined-name datum)
  (and (pair? datum) (pair? (cdr datum))
       (memq (car datum) '(define define-syntax define-values define-struct struct define-syntax-rule define-record-type))
       (let ([target (cadr datum)])
         (let loop ([t target])
           (cond [(symbol? t) t]
                 [(and (pair? t) (memq (car datum) '(define-values)) (pair? t)) (loop (car t))]
                 [(pair? t) (loop (car t))]
                 [else #f])))))

(define (note-definition! datum where offset)
  (define name (defined-name datum))
  (when name
    (hash-update! definitions name
                  (lambda (old) (cons (list where offset) (filter (lambda (d) (not (equal? (car d) where))) old)))
                  '())))

;; Remembers the formals a definition was written with, for argument lists.
(define (note-formals! datum)
  (define name (defined-name datum))
  (when name
    (define target (cadr datum))
    (cond [(and (eq? (car datum) 'define) (pair? target) (symbol? (car target)))
           (hash-set! formals-of name (cdr target))]
          [(and (eq? (car datum) 'define) (symbol? target) (pair? (cddr datum)) (pair? (caddr datum))
                (memq (car (caddr datum)) '(lambda λ)) (pair? (cdr (caddr datum))))
           (hash-set! formals-of name (cadr (caddr datum)))])))

;; Each form of TEXT as a syntax object with its offset in TEXT.
(define (read-forms text source)
  (define in (open-input-string text))
  (port-count-lines! in)
  (parameterize ([read-accept-reader #t] [read-accept-lang #t])
    (let loop ([acc '()])
      (define stx (read-syntax source in))
      (if (eof-object? stx)
          (reverse acc)
          (loop (cons stx acc))))))

(define (offset-of stx base) (+ base (sub1 (or (syntax-position stx) 1))))

;; module+, and module* with #f for its language, hold code that sees the
;; enclosing module. Racket allows them only in a module body, so one evaluated
;; alone runs its body in the module's namespace.
(define (submodule-body stx)
  (define l (and (syntax? stx) (syntax->list stx)))
  (define head (and (pair? l) (syntax-e (car l))))
  (cond [(and (eq? head 'module+) (pair? (cdr l))) (cddr l)]
        [(and (eq? head 'module*) (>= (length l) 3) (not (syntax-e (caddr l)))) (cdddr l)]
        [else #f]))

(define (user-eval stx ns)
  (note-formals! (if (syntax? stx) (syntax->datum stx) stx))
  (define body (submodule-body stx))
  (define form (cond [body (datum->syntax #f (cons 'begin body) stx)]
                     [(syntax? stx) stx]
                     [else (datum->syntax #f stx)]))
  (parameterize ([current-namespace ns])
    (eval (namespace-syntax-introduce form ns))))

(define (eval-text text where base ns)
  (for ([stx (in-list (read-forms text (if (string? where) where "buffer")))])
    (note-definition! (syntax->datum stx) where (offset-of stx base))
    (call-with-values (lambda () (user-eval stx ns)) void)))

;; The definitions a module file holds, for find-definitions.
(define (index-module-file path)
  (define text (call-with-input-file path port->string*))
  (with-handlers ([exn:fail? void])
    (for ([stx (in-list (read-forms text path))])
      (define d (syntax->datum stx))
      (define body
        (if (and (pair? d) (eq? (car d) 'module))
            (let ([e (syntax-e stx)]) (if (and (list? e) (= (length e) 4)) (let ([mb (syntax-e (cadddr e))]) (if (pair? mb) (cdr mb) '())) (cdddr e)))
            (list stx)))
      (for ([f (in-list body)] #:when (syntax? f))
        (note-definition! (syntax->datum f) path (offset-of f 0))
        (note-formals! (syntax->datum f))))))

(define (port->string* in) (let ([o (open-output-string)]) (copy-port-simple in o) (get-output-string o)))
(define (copy-port-simple in out)
  (let loop () (define s (read-string 65536 in)) (unless (eof-object? s) (write-string s out) (loop))))

(define (load-path path)
  (if (module-file? path)
      (begin (index-module-file path) (run-module path))
      (eval-text (call-with-input-file path port->string*) path 0 repl-ns)))

;;; Errors.

(define (condition-text e)
  (cond [(exn? e) (exn-message e)]
        [else (format "uncaught exception: ~a" (printed e))]))

(define (condition-kind e)
  (format "   [Condition of type ~a]"
          (if (exn? e)
              (let ([n (symbol->string (vector-ref (struct->vector e) 0))])
                (if (string-prefix? n "struct:") (substring n 7) n))
              "raise")))

(define server-file (variable-reference->module-source (#%variable-reference)))

;; Racket keeps no frames with variables. The context is each procedure's name
;; and where its code is, innermost first.
(define (context-of e)
  (if (exn? e)
      (for/list ([c (in-list (continuation-mark-set->context (exn-continuation-marks e)))]
                 #:unless (let ([loc (cdr c)]) (and loc (equal? (srcloc-source loc) server-file)))
                 #:unless (and (car c) (string-contains? (symbol->string (car c)) (path->string server-file)))
                 #:when (or (car c) (cdr c)))
        c)
      '()))

(define (file-name src)
  (if (path? src) (let-values ([(dir name _) (split-path src)]) (path->string name)) (format "~a" src)))

;; A frame as "name file:line:column". Racket names a module's top level
;; "body of" its full path, which the file's name says shorter.
(define (frame-text c)
  (define loc (cdr c))
  (define name
    (and (car c)
         (let ([n (symbol->string (car c))])
           (cond [(regexp-match #rx"^body of \"(.*)\"$" n) => (lambda (m) (string-append "body of " (file-name (string->path (cadr m)))))]
                 [else n]))))
  (define where
    (and loc (srcloc-source loc)
         (format "~a:~a:~a" (file-name (srcloc-source loc)) (or (srcloc-line loc) "?") (or (srcloc-column loc) "?"))))
  (string-join (filter values (list name where)) " "))

;;; The debugger. Each level is the error, its context, and how to abort the
;;; request that raised it.

(struct level (number condition frames abort))
(define levels '())

(define (frames->swank frames)
  (for/list ([f (in-list frames)] [i (in-naturals)])
    (list i (frame-text f) '(:restartable nil))))

(define (debugger e abort)
  (define n (add1 (length levels)))
  (define lvl (level n e (context-of e) abort))
  (flush-user-output)
  (dynamic-wind
    (lambda () (set! levels (cons lvl levels)))
    (lambda ()
      (send (list ':debug 1 n (list (condition-text e) (condition-kind e) '())
                  (list (list "ABORT" (if (= n 1) "Return to the REPL" (format "Return to debug level ~a" (sub1 n)))))
                  (frames->swank (level-frames lvl))
                  '()))
      (send (list ':debug-activate 1 n 'nil))
      (let loop () (serve-one) (loop)))
    (lambda ()
      (set! levels (cdr levels))
      (send (list ':debug-return 1 n 'nil)))))

(define (abort-level lvl) (when lvl ((level-abort lvl))))
(define (find-level n) (findf (lambda (l) (= (level-number l) n)) levels))

;;; Names, arguments, and documentation.

;; What SYM names in NS: (values 'value v), (values 'syntax #f), or (values #f #f).
(define (lookup sym ns)
  (define found
    (with-handlers ([exn:fail:syntax? (lambda (_) 'syntax)] [exn:fail? (lambda (_) #f)])
      (box (namespace-variable-value sym #t #f ns))))
  (cond [(box? found) (values 'value (unbox found))]
        [(eq? found 'syntax)
         ;; A procedure with keywords, such as sort, is bound as syntax that
         ;; expands to the procedure.
         (define v (with-handlers ([(lambda (_) #t) (lambda (_) #f)])
                     (parameterize ([current-namespace ns])
                       (eval (namespace-syntax-introduce (datum->syntax #f sym) ns)))))
         (if (procedure? v) (values 'value v) (values 'syntax #f))]
        [else (values #f #f)]))

(define (arity-formals p)
  (define a (procedure-arity p))
  (define-values (required accepted) (procedure-keywords p))
  (define lowest (let loop ([a a]) (cond [(exact-integer? a) a] [(arity-at-least? a) (arity-at-least-value a)] [(pair? a) (apply min (map loop a))] [else 0])))
  (define highest (let loop ([a a]) (cond [(exact-integer? a) a] [(arity-at-least? a) +inf.0] [(pair? a) (apply max (map loop a))] [else 0])))
  (define positional
    (for/list ([i (in-range 1 (add1 (if (eqv? highest +inf.0) lowest highest)))])
      (if (> i lowest) (string->symbol (format "[arg~a]" i)) (string->symbol (format "arg~a" i)))))
  (define keywords
    (append*
     (for/list ([k (in-list (or accepted '()))])
       (define name (string->symbol (keyword->string k)))
       (if (memq k required) (list k name) (list (string->symbol (format "[#:~a" k)) (string->symbol (format "~a]" name)))))))
  (define fixed (append positional keywords))
  (if (eqv? highest +inf.0) (append fixed 'rest) fixed))

(define (arglist-of name ns)
  (define sym (if (symbol? name) name (string->symbol name)))
  (define-values (kind v) (lookup sym ns))
  (and (eq? kind 'value) (procedure? v)
       (cons sym (hash-ref formals-of sym (lambda () (arity-formals v))))))

(define (atom-text x)
  (cond [(symbol? x) (symbol->string x)]
        [(keyword? x) (string-append "#:" (keyword->string x))]
        [(pair? x) (string-append "[" (string-join (map atom-text x) " ") "]")]
        [else (written x)]))

;; The arglist as text, with positional argument ARG marked the way swank:autodoc marks it.
(define (arglist-text arglist arg)
  (define formals (cdr arglist))
  (define fixed (let loop ([f formals]) (if (pair? f) (cons (car f) (loop (cdr f))) '())))
  (define rest (let loop ([f formals]) (if (pair? f) (loop (cdr f)) (and (symbol? f) f))))
  (define mark (lambda (x) (string-append "===> " (atom-text x) " <===")))
  (define positions
    (let loop ([f fixed] [i 0] [after-keyword #f])
      (cond [(null? f) '()]
            [(keyword? (car f)) (cons #f (loop (cdr f) i #t))]
            [after-keyword (cons #f (loop (cdr f) i #f))]
            [else (cons i (loop (cdr f) (add1 i) #f))])))
  (define npos (length (filter values positions)))
  (define target (and arg (if (< arg npos) arg (and rest npos))))
  (string-append
   "(" (atom-text (car arglist))
   (apply string-append
          (for/list ([x (in-list fixed)] [p (in-list positions)])
            (string-append " " (if (and p (eqv? p target)) (mark x) (atom-text x)))))
   (if rest (string-append " . " (if (eqv? target npos) (mark rest) (atom-text rest))) "")
   ")"))

(define (cursor-marker? x)
  (and (symbol? x) (string-suffix? (symbol->string x) "%cursor-marker%")))

;; The lists of FORM that hold the cursor, innermost first.
(define (cursor-path form)
  (cond [(not (pair? form)) #f]
        [(memf cursor-marker? form) (list form)]
        [else (for/or ([x (in-list form)])
                (define p (cursor-path x))
                (and p (append p (list form))))]))

(define (index-where pred xs)
  (for/first ([x (in-list xs)] [i (in-naturals)] #:when (pred x)) i))

(define (autodoc form ns)
  (let loop ([path (or (cursor-path form) '())] [arg-at #t])
    (if (null? path)
        '(:not-available t)
        (let* ([l (car path)]
               [head (and (pair? l) (string? (car l)) (car l))]
               [arglist (and head (arglist-of head ns))])
          (if arglist
              (let* ([k (or (index-where cursor-marker? l) (index-where (lambda (x) (memq x path)) l))]
                     [arg (and arg-at k (>= k 2) (- k 2))])
                (list (arglist-text arglist arg) 't))
              (loop (cdr path) #f))))))

(define (describe name ns)
  (define sym (string->symbol name))
  (define-values (kind v) (lookup sym ns))
  (case kind
    [(value)
     (if (procedure? v)
         (format "~a is a procedure.\n~a" sym (arglist-text (arglist-of sym ns) #f))
         (format "~a is a variable.\nIts value is ~a" sym (printed v)))]
    [(syntax) (format "~a is syntax." sym)]
    [else (format "~a is not defined." sym)]))

;; The names in the namespace that contain QUERY, as Swank's apropos gives them.
(define (apropos query ns)
  (define q (string-downcase query))
  (define names
    (sort (for/list ([s (in-list (namespace-mapped-symbols ns))]
                     #:when (string-contains? (string-downcase (symbol->string s)) q))
            s)
          symbol<?))
  (for/list ([s (in-list (take names (min 500 (length names))))])
    (define-values (kind v) (lookup s ns))
    (list ':designator (symbol->string s)
          (cond [(eq? kind 'syntax) ':macro]
                [(procedure? v) ':function]
                [else ':variable])
          (if (and (eq? kind 'value) (procedure? v)) (arglist-text (arglist-of s ns) #f) ':not-documented))))

;; Where the docs index can find NAME: "lib" and the modules it is imported from
;; and defined in, as collection paths such as racket/base; "local" when the
;; project defines it, so no manual has it; or nothing when it is not bound.
(define (doc-modules name ns)
  (define b (with-handlers ([exn:fail? (lambda (_) #f)])
              (parameterize ([current-namespace ns])
                (identifier-binding (namespace-symbol->identifier (string->symbol name))))))
  (define (collection-name mpi)
    (define-values (p _) (module-path-index-split mpi))
    (cond [(symbol? p) (symbol->string p)]
          [(and (pair? p) (eq? (car p) 'lib) (string? (cadr p))) (regexp-replace #rx"[.]rkt$" (cadr p) "")]
          [else
           (define r (with-handlers ([exn:fail? (lambda (_) #f)]) (resolved-module-path-name (module-path-index-resolve mpi))))
           (define rel (and (path? r) (parameterize ([current-namespace server-ns])
                                       ((dynamic-require 'setup/collects 'path->collects-relative) r))))
           (and (pair? rel) (eq? (car rel) 'collects)
                (regexp-replace #rx"[.](rkt|ss|scm)$" (string-join (map bytes->string/utf-8 (cdr rel)) "/") ""))]))
  (cond [(not (pair? b)) '()]
        [else
         (define names (remove-duplicates (filter values (map collection-name (list (caddr b) (car b))))))
         (if (null? names) '("local") (cons "lib" names))]))

(define core-forms
  '(quote quasiquote lambda λ case-lambda if set! begin begin0 define define-values define-syntax
    let-values letrec-values module module* require provide #%app #%top))

(define (classify name ns)
  (define sym (string->symbol name))
  (define-values (kind v) (lookup sym ns))
  (cond [(and (eq? kind 'syntax) (memq sym core-forms)) "special"]
        [(eq? kind 'syntax) "macro"]
        [(and (eq? kind 'value) (procedure? v)) "function"]
        [else ""]))

(define base-names (for/hasheq ([s (in-list (namespace-mapped-symbols (make-base-namespace)))]) (values s #t)))

(define (completions prefix form ns)
  (define entries
    (for/list ([s (in-list (namespace-mapped-symbols ns))]
               #:when (string-prefix? (symbol->string s) prefix))
      (define-values (kind v) (lookup s ns))
      (define label (symbol->string s))
      (list label
            (cond [(and (eq? kind 'value) (procedure? v)) "-f------"]
                  [(eq? kind 'value) "b-------"]
                  [else "-----m--"])
            (cond [(hash-ref definitions s #f) 1]
                  [(hash-ref base-names s #f) 2]
                  [else 3]))))
  (define sorted (sort entries (lambda (a b) (or (< (caddr a) (caddr b))
                                                 (and (= (caddr a) (caddr b)) (string<? (car a) (car b)))))))
  (for/list ([e (in-list (take sorted (min 80 (length sorted))))])
    (define arglist (and (string=? (cadr e) "-f------") (arglist-of (car e) ns)))
    (append e (list (if arglist (arglist-text arglist #f) 'nil) 'nil))))

;; The languages a #lang line can name. #lang X reads with X's reader submodule
;; or with X/lang/reader, so a collection with lang/reader.rkt is a language and
;; so is a module with a reader submodule, main.rkt standing for its collection.
;; Finding them reads every module, so the list is kept for the session.
(define known-languages #f)
(define (languages . _)
  (unless known-languages (set! known-languages (find-languages)))
  known-languages)

(define (find-languages)
  (define-values (links find-links-file)
    (parameterize ([current-namespace server-ns])
      (values (dynamic-require 'setup/link 'links) (dynamic-require 'setup/dirs 'find-links-file))))
  (define (linked f root?)
    (with-handlers ([exn:fail? (lambda (_) '())])
      (if root?
          (links #:file (or f (find-links-file)) #:root? #t)
          (links #:file (or f (find-links-file)) #:with-path? #t))))
  (define link-files (filter (lambda (f) (or (not f) (path? f))) (current-library-collection-links)))
  (define found (make-hash))
  (define (reader-submodule? file)
    (with-handlers ([exn:fail? (lambda (_) #f)])
      (call-with-input-file file (lambda (in) (regexp-match? #px#"\\(module[*+]? reader[\\s)]" in)))))
  (define (scan dir name depth)
    (for ([p (in-list (with-handlers ([exn:fail? (lambda (_) '())]) (directory-list dir)))])
      (define s (path->string p))
      (define full (build-path dir p))
      (cond [(member s '("compiled" "doc" "private" "tests" "scribblings")) (void)]
            [(equal? s "lang")
             (when (and name (ormap (lambda (r) (file-exists? (build-path full r))) '("reader.rkt" "reader.ss")))
               (hash-set! found name #t))]
            [(and name (regexp-match #rx"^(.*)[.]rkt$" s))
             => (lambda (m) (when (reader-submodule? full)
                              (hash-set! found (if (equal? (cadr m) "main") name (string-append name "/" (cadr m))) #t)))]
            [(and (< depth 4) (regexp-match? #rx"^[a-z0-9_+-]+$" s) (directory-exists? full))
             (scan full (if name (string-append name "/" s) s) (add1 depth))])))
  (for ([root (in-list (remove-duplicates
                        (append (current-library-collection-paths)
                                (append-map (lambda (f) (linked f #t)) link-files))))]
        #:when (directory-exists? root))
    (scan root #f 0))
  (for* ([f (in-list link-files)] [l (in-list (linked f #f))] #:when (directory-exists? (cdr l)))
    (scan (cdr l) (car l) 1))
  (sort (hash-keys found) string<?))

(define (macroexpand text all? ns)
  (parameterize ([current-namespace ns])
    (define stx (namespace-syntax-introduce (datum->syntax #f (read (open-input-string text))) ns))
    (define out (open-output-string))
    (pretty-write (syntax->datum (if all? (expand stx) (expand-once stx))) out)
    (string-trim (get-output-string out) #:left? #f)))

;; Macro stepping, as swank-macrostep answers it: one step of the macro form,
;; and where each macro form in the expansion starts, so the editor can step
;; into it. The editor counts offsets in UTF-16 units.

;; Forms whose insides are data or templates, not code to expand.
(define quoting-forms '(quote quasiquote quote-syntax syntax quasisyntax syntax-rules))

(define (macro? sym ns) (and (symbol? sym) (equal? (classify (symbol->string sym) ns) "macro")))

(define (utf16-offset text pos)
  (+ pos (for/sum ([c (in-string text 0 pos)]) (if (> (char->integer c) #xFFFF) 1 0))))

(define (macro-spots text ns)
  ;; Without line counting, positions count bytes, not characters.
  (define in (open-input-string text))
  (port-count-lines! in)
  (define stx (with-handlers ([exn:fail? (lambda (_) #f)]) (read-syntax 'expansion in)))
  (let walk ([s stx])
    (define l (and (syntax? s) (syntax->list s)))
    (define head (and (pair? l) (syntax-e (car l))))
    (cond [(or (not (pair? l)) (memq head quoting-forms)) '()]
          [(macro? head ns)
           (cons (list (symbol->string head) ':macro (utf16-offset text (sub1 (syntax-position s))))
                 (append-map walk l))]
          [else (append-map walk l)])))

(define (macrostep text ns)
  (parameterize ([current-namespace ns])
    (define form (read (open-input-string text)))
    (cond
      [(not (and (pair? form) (macro? (car form) ns))) (list ':error "Not a macro form")]
      [else
       (with-handlers ([exn:fail? (lambda (e) (list ':error (exn-message e)))])
         (define out (open-output-string))
         (pretty-write (syntax->datum (expand-once (namespace-syntax-introduce (datum->syntax #f form) ns))) out)
         (define expansion (string-trim (get-output-string out) #:left? #f))
         (list ':ok expansion (macro-spots expansion ns)))])))

;;; The project. Its packages come from info.rkt, and its tests are the test
;;; submodules of its modules.

(define (dep-name d) (if (string? d) d (car d)))
(define (dep-version d)
  (let ([v (and (pair? d) (memq '#:version d))]) (if (and v (pair? (cdr v))) (cadr v) "")))

(define (dependency-info root . _)
  (define get-info/full (dynamic-require 'setup/getinfo 'get-info/full))
  (define installed-pkg-names (dynamic-require 'pkg/lib 'installed-pkg-names))
  (define info (with-handlers ([exn:fail? (lambda (_) #f)]) (get-info/full (string->path root))))
  (define deps (if info (append (info 'deps (lambda () '())) (info 'build-deps (lambda () '()))) '()))
  (define have (append (installed-pkg-names #:scope 'installation)
                       (with-handlers ([exn:fail? (lambda (_) '())]) (installed-pkg-names #:scope 'user))))
  (define pkg-directory (dynamic-require 'pkg/lib 'pkg-directory))
  (define dirs (make-hash))
  (define (dir-of name) (hash-ref! dirs name (lambda () (with-handlers ([exn:fail? (lambda (_) #f)]) (pkg-directory name)))))
  (define infos (make-hash))
  (define (info-of name)
    (hash-ref! infos name (lambda () (let ([dir (dir-of name)]) (and dir (with-handlers ([exn:fail? (lambda (_) #f)]) (get-info/full dir)))))))
  (define builds (make-hash))
  (define (built-for name) (hash-ref! builds name (lambda () (let ([dir (dir-of name)]) (and dir (compiled-for dir))))))
  ;; The installed packages `name` needs, itself first, each once.
  (define (closure name)
    (let loop ([todo (list name)] [seen '()])
      (cond [(null? todo) (reverse seen)]
            [(or (member (car todo) seen) (not (dir-of (car todo)))) (loop (cdr todo) seen)]
            [else (define info (info-of (car todo)))
                  (loop (append (cdr todo) (if info (map dep-name (info 'deps (lambda () '()))) '()))
                        (cons (car todo) seen))])))
  (define (problem name)
    (define stale (filter (lambda (n) (let ([v (built-for n)]) (and v (not (equal? v (version)))))) (closure name)))
    (if (null? stale)
        ""
        (format "~a ~a compiled for Racket ~a, not ~a, so ~a cannot load."
                (names-text stale) (if (null? (cdr stale)) "is" "are") (built-for (car stale)) (version)
                name)))
  (for/list ([d (in-list (remove-duplicates deps (lambda (a b) (equal? (dep-name a) (dep-name b)))))])
    (define name (dep-name d))
    ;; A dependency on "racket" names the Racket version, which is the one running.
    (define racket? (equal? name "racket"))
    (define installed? (and (or (member name have) racket?) #t))
    (define info (and installed? (not racket?) (info-of name)))
    (list ':name name ':version (dep-version d) ':source "raco"
          ':installed installed? ':loaded #f
          ':installed-version (cond [racket? (version)] [info (let ([v (info 'version (lambda () ""))]) (if (string? v) v ""))] [else ""])
          ':problem (if (and installed? (not racket?)) (problem name) ""))))

;; "a", "a and b", or "a, b and 3 more".
(define (names-text names)
  (cond [(null? (cdr names)) (car names)]
        [(null? (cddr names)) (format "~a and ~a" (car names) (cadr names))]
        [else (format "~a, ~a and ~a more" (car names) (cadr names) (- (length names) 2))]))

;; The Racket version a package's compiled files are for, from the header of
;; the first .zo file under `dir`; #f when it has none.
(define (compiled-for dir)
  (define (zo-version file)
    (with-handlers ([exn:fail? (lambda (_) #f)])
      (call-with-input-file file
        (lambda (in)
          (and (equal? (read-bytes 2 in) #"#~")
               (let ([n (read-byte in)]) (and (fixnum? n) (bytes->string/utf-8 (read-bytes n in) #\?))))))))
  (let/ec found
    (let walk ([d dir] [depth 0])
      (when (< depth 5)
        (for ([name (in-list (with-handlers ([exn:fail? (lambda (_) '())]) (directory-list d)))])
          (define p (build-path d name))
          (when (directory-exists? p)
            (if (equal? (path->string name) "compiled")
                (for ([z (in-list (directory-list p))] #:when (regexp-match? #rx"[.]zo$" (path->string z)))
                  (found (zo-version (build-path p z))))
                (walk p (add1 depth)))))))
    #f))

;; The catalogs raco pkg installs from, in the order it asks them.
(define (package-catalogs . _)
  ((dynamic-require 'pkg/lib 'pkg-config-catalogs)))

;; Each installed package and the packages its info.rkt names in deps, for the
;; dependency tree.
(define (installed-deps . _)
  (define get-info/full (dynamic-require 'setup/getinfo 'get-info/full))
  (define installed-pkg-names (dynamic-require 'pkg/lib 'installed-pkg-names))
  (define pkg-directory (dynamic-require 'pkg/lib 'pkg-directory))
  (define names (remove-duplicates
                 (append (installed-pkg-names #:scope 'installation)
                         (with-handlers ([exn:fail? (lambda (_) '())]) (installed-pkg-names #:scope 'user)))))
  (for/list ([name (in-list names)])
    (define info (with-handlers ([exn:fail? (lambda (_) #f)])
                   (let ([dir (pkg-directory name)]) (and dir (get-info/full dir)))))
    (cons name (if info (remove "racket" (remove-duplicates (map dep-name (info 'deps (lambda () '()))))) '()))))

(define skipped-folders '("compiled" "node_modules"))

;; The project's modules that declare a test submodule, in order.
(define (test-files root)
  (sort
   (let walk ([dir root])
     (append*
      (for/list ([name (in-list (directory-list dir))])
        (define p (build-path dir name))
        (define n (path->string name))
        (cond [(directory-exists? p)
               (if (or (member n skipped-folders) (string-prefix? n ".")) '() (walk p))]
              [(and (string-suffix? n ".rkt") (not (equal? n "info.rkt"))
                    (regexp-match? #rx"[(]module[+*]? test[ )\n]" (call-with-input-file p port->string*)))
               (list p)]
              [else '()]))))
   string<? #:key path->string))

(define (node-failed? node) (eq? (cadr (memq ':status node)) ':failed))

(define (test-node name kind failed? message [children '()])
  (list ':id 'nil ':framework "rackunit" ':name name ':kind kind ':status (if failed? ':failed ':passed)
        ':message (or message 'nil) ':children children))

;; Runs each test submodule in a fresh namespace that shares rackunit with this
;; server, so the server sees each test-case's name and outcome.
(define (run-tests . _)
  (define root (current-directory))
  (define t0 (current-inexact-milliseconds))
  (define rackunit? (with-handlers ([exn:fail? (lambda (_) #f)])
                      (parameterize ([current-namespace server-ns]) (dynamic-require 'rackunit #f) (dynamic-require 'rackunit/log #f) #t)))
  (define (ru sym) (parameterize ([current-namespace server-ns]) (dynamic-require 'rackunit sym)))
  (define test-log (and rackunit? (parameterize ([current-namespace server-ns]) (dynamic-require 'rackunit/log 'test-log))))
  (define (counts) (if test-log (test-log #:display? #f #:exit? #f) (cons 0 0)))
  (define passed 0)
  (define failed 0)
  (define (leaf! failed?) (if failed? (set! failed (add1 failed)) (set! passed (add1 passed))))
  (define suites
    (for/list ([p (in-list (test-files root))])
      (define cases '())
      (define outside (open-output-string))
      (define before (counts))
      (define in-cases (cons 0 0))
      (define load-error
        (with-handlers ([(lambda (e) (not (exn:break? e))) (lambda (e) (condition-text e))])
          (define ns (make-base-namespace))
          (when rackunit?
            (namespace-attach-module server-ns 'rackunit ns)
            (namespace-attach-module server-ns 'rackunit/log ns))
          (define around (and rackunit? (ru 'current-test-case-around)))
          (define default-around (and around (around)))
          (parameterize ([current-namespace ns] [current-error-port outside])
            (call-with-compilation-manager
             (lambda ()
               (define (run) (dynamic-require `(submod ,p test) #f))
               (if around
                   (parameterize ([around
                                   (lambda (thunk)
                                     (define name ((ru 'current-test-name)))
                                     (define c0 (counts))
                                     (define o (open-output-string))
                                     (parameterize ([current-error-port o]) (default-around thunk))
                                     (define c1 (counts))
                                     (define f? (> (car c1) (car c0)))
                                     (set! in-cases (cons (+ (car in-cases) (- (car c1) (car c0))) (+ (cdr in-cases) (- (cdr c1) (cdr c0)))))
                                     (set! cases (cons (test-node (or name "test-case") ':test f? (and f? (get-output-string o))) cases)))])
                     (run))
                   (run)))))
          #f))
      (define after (counts))
      (define out-failed (- (car after) (car before) (car in-cases)))
      (define out-total (- (cdr after) (cdr before) (cdr in-cases)))
      (define children
        (append (reverse cases)
                (if (> out-total 0)
                    (list (test-node (format "~a check~a outside a test-case" out-total (if (= out-total 1) "" "s"))
                                     ':test (> out-failed 0) (and (> out-failed 0) (get-output-string outside))))
                    '())
                (if load-error (list (test-node "loading the test submodule" ':test #t load-error)) '())))
      (for ([c (in-list children)]) (leaf! (node-failed? c)))
      (test-node (path->string (find-relative-path root p)) ':suite
                 (ormap node-failed? children) #f children)))
  (list ':passed passed ':failed failed ':skipped 0 ':seconds (/ (- (current-inexact-milliseconds) t0) 1000.0)
        ':frameworks (if rackunit? '("rackunit") '()) ':tests suites))

;;; Requests.

(define (location where offset)
  (list ':location (if (string? where) (list ':file where) (list ':buffer (cadr where)))
        (list ':position (add1 offset)) (list ':snippet "")))

(define (check-text text [file #f] . _)
  (with-handlers ([exn:fail:read?
                   (lambda (e)
                     (define locs (exn:fail:read-srclocs e))
                     (define at (if (and (pair? locs) (srcloc-position (car locs))) (sub1 (srcloc-position (car locs))) 0))
                     (list ':compilation-result
                           (list (list ':message (regexp-replace #rx"^check:[0-9]+:[0-9]+: " (exn-message e) "") ':severity ':read-error
                                       ':location (location '(buffer "check") at)))
                           'nil 0))])
    (read-forms text "check")
    (list ':compilation-result '() 't 0)))

(define (shown-values vals)
  (filter (lambda (v) (not (void? v))) vals))

(define (listener-eval input)
  (define ns (current-ns))
  (for ([stx (in-list (read-forms input "repl"))])
    (call-with-values (lambda () (user-eval stx ns))
      (lambda vals
        (flush-user-output)
        (for ([v (in-list (shown-values vals))])
          (send (list ':write-string (string-append (printed v) "\n") ':repl-result))))))
  'nil)

(define (eval-and-grab-output text)
  (define ns (current-ns))
  (define o (open-output-string))
  (define forms (read-forms text "eval"))
  ;; The values of the last form.
  (define vals
    (parameterize ([current-output-port o])
      (for/fold ([vals '()]) ([stx (in-list forms)])
        (call-with-values (lambda () (user-eval stx ns)) list))))
  (define shown (map printed (shown-values vals)))
  (define last-form (and (pair? forms) (syntax->datum (last forms))))
  (list (get-output-string o)
        (cond [(pair? shown) (string-join shown "\n")]
              ;; A definition shows its name, as defun does in Common Lisp.
              [(and last-form (defined-name last-form)) => symbol->string]
              [else "; No value"])))

(define (compile-string text buffer position file . _)
  (define start (let ([p (assq ':position position)]) (if p (sub1 (cadr p)) 0)))
  (define t0 (current-inexact-milliseconds))
  (eval-text text (if (string? file) file (list 'buffer buffer)) start (current-ns))
  (list ':compilation-result '() 't (/ (- (current-inexact-milliseconds) t0) 1000.0) 'nil 'nil))

(define (compile-file path . _)
  (define t0 (current-inexact-milliseconds))
  (load-path path)
  (list ':compilation-result '() 't (/ (- (current-inexact-milliseconds) t0) 1000.0) 'nil 'nil))

(define (load-file path)
  (load-path path)
  "t")

(define (find-definitions name)
  (define s (string->symbol name))
  (for/list ([d (in-list (hash-ref definitions s '()))])
    (list (format "(define ~a)" s) (location (car d) (cadr d)))))

(define (backtrace start end)
  (define fs (if (pair? levels) (frames->swank (level-frames (car levels))) '()))
  (filter (lambda (f) (and (>= (car f) start) (or (not (exact-integer? end)) (< end 0) (< (car f) end)))) fs))

(define (eval-in-frame text . _)
  (define ns (current-ns))
  (string-join (map printed (shown-values (call-with-values (lambda () (user-eval (datum->syntax #f (read (open-input-string text))) ns)) list))) "\n"))

(define handlers
  (hasheq 'swank-repl:listener-eval listener-eval
          'swank:eval-and-grab-output eval-and-grab-output
          'swank:compile-string-for-emacs compile-string
          'swank:compile-file-for-emacs compile-file
          'swank:load-file load-file
          'zparen::completions (lambda (prefix [form #f] . _) (completions prefix form (current-ns)))
          'swank:autodoc (lambda (form . _) (autodoc form (current-ns)))
          'swank:documentation-symbol (lambda (name . _) (describe name (current-ns)))
          'swank:find-definitions-for-emacs find-definitions
          'swank:swank-macroexpand-1 (lambda (text . _) (macroexpand text #f (current-ns)))
          'swank:swank-macroexpand-all (lambda (text . _) (macroexpand text #t (current-ns)))
          'swank-macrostep:macrostep-expand-1 (lambda (text . _) (macrostep text (current-ns)))
          'swank:backtrace backtrace
          'swank:frame-locals-and-catch-tags (lambda _ (list '() '()))
          'zparen::eval-in-frame-quietly eval-in-frame
          'swank:invoke-nth-restart-for-emacs (lambda (n i . _) (abort-level (find-level n)) 'nil)
          'swank:sldb-abort (lambda () (abort-level (and (pair? levels) (car levels))) 'nil)
          'swank:throw-to-toplevel (lambda () (abort-level (and (pair? levels) (last levels))) 'nil)
          'zparen::check-text check-text
          'zparen::dependency-info dependency-info
          'zparen::installed-deps installed-deps
          'zparen::package-catalogs package-catalogs
          'zparen:run-system-tests run-tests
          'zparen:rerun-tests run-tests
          'zparen::languages languages
          'swank:apropos-list-for-emacs (lambda (query . _) (apropos query (current-ns)))
          'zparen::doc-modules (lambda (name . _) (doc-modules name (current-ns)))
          'zparen::classify-symbols (lambda (names) (for/list ([n (in-list names)]) (classify n (current-ns))))
          'swank:connection-info (lambda () (list ':lisp-implementation (list ':type "Racket" ':version (version))))))

;; Requests that may run a module that is not loaded yet, to evaluate in it.
(define evaluating '(swank:eval-and-grab-output swank:compile-string-for-emacs zparen::eval-in-frame-quietly))

;; A request's arguments as Swank writes them: quoted data, nil, and t.
(define (argument x)
  (cond [(and (pair? x) (eq? (car x) 'quote) (pair? (cdr x))) (cadr x)]
        [(eq? x 'nil) '()]
        [(eq? x 't) #t]
        [else x]))

(define busy #f)
(define busy-lock (make-semaphore 1))
(define (set-busy! b) (call-with-semaphore busy-lock (lambda () (set! busy b))))

(define (serve-request call pkg id)
  (define done #f)
  (define why "Aborted")
  (define (reply outcome)
    (unless done
      (set! done #t)
      (flush-user-output)
      (with-handlers ([exn:fail? (lambda (e) (send (list ':return (list ':abort (exn-message e)) id)))])
        (send (list ':return outcome id)))))
  (let/ec abort
    (dynamic-wind
      void
      (lambda ()
        (define h (and (pair? call) (hash-ref handlers (car call) #f)))
        (reply
         (if h
             (list ':ok
                   (with-handlers ([(lambda (e) #t)
                                    (lambda (e)
                                      (set-busy! #f)
                                      (debugger e (lambda () (set! why (condition-text e)) (abort #f))))])
                     (parameterize ([current-ns (namespace-for pkg (memq (car call) evaluating))])
                       (dynamic-wind
                         (lambda () (set-busy! #t))
                         (lambda () (parameterize-break #t (apply h (map argument (cdr call)))))
                         (lambda () (set-busy! #f))))))
             (list ':abort "unsupported"))))
      ;; A request left by an abort, its own or an outer one, still gets its reply.
      (lambda () (reply (list ':abort why))))))

;;; Incoming messages. A reader thread takes each message as it comes, so
;;; :emacs-interrupt reaches an evaluation that is still running.

(define main-thread (current-thread))
(define inbox (make-channel))

(define reader
  (thread
   (lambda ()
     (let loop ()
       (define m (recv))
       (cond [(eof-object? m) (exit 0)]
             [(and (pair? m) (eq? (car m) ':emacs-interrupt))
              (call-with-semaphore busy-lock (lambda () (when busy (break-thread main-thread))))
              (loop)]
             [else (channel-put inbox m) (loop)])))))

(define (serve-one)
  (define m (channel-get inbox))
  (when (and (pair? m) (eq? (car m) ':emacs-rex) (= (length m) 5))
    (serve-request (cadr m) (caddr m) (list-ref m 4))))

(parameterize ([current-output-port user-out]
               [current-error-port user-out]
               [current-input-port (open-input-string "")]
               [current-namespace repl-ns]
               [print-as-expression #t])
  (parameterize-break #f
    (let main ()
      (with-handlers ([(lambda (e) #t)
                       (lambda (e)
                         (fprintf server-err "~a\n" (condition-text e))
                         (flush-output server-err))])
        (let loop () (serve-one) (loop)))
      (main))))
