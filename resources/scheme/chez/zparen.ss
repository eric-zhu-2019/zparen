;; ZParen's Chez Scheme server. It speaks the subset of the Swank protocol in
;; docs/multi-language.md on stdin and stdout, so the IDE talks to Chez as it
;; talks to SBCL. Run it as: chez --script zparen.ss [--no-debug-code]

(define current-attachments
  (guard (c [#t #f]) (eval '(lambda () (#%$current-attachments)))))

;; Chez before 10 has no continuation attachments, so it runs without debug code.
(define debug-code?
  (and current-attachments (not (member "--no-debug-code" (command-line-arguments)))))
(generate-inspector-information #t)
(generate-procedure-source-information #t)

;;; Messages: a 6-digit hex count of UTF-8 bytes, then one s-expression.

(define protocol-in (standard-input-port))
(define protocol-out (standard-output-port))

;; The next message, or the eof object once the IDE closes stdin.
(define (recv)
  (call/cc
    (lambda (k)
      (define (read-bytes n)
        (let ([bv (get-bytevector-n protocol-in n)])
          (if (or (eof-object? bv) (< (bytevector-length bv) n)) (k (eof-object)) bv)))
      (let ([n (string->number (utf8->string (read-bytes 6)) 16)])
        (read (open-input-string (utf8->string (read-bytes n))))))))

;; Swank's reader is Common Lisp's: nil is the empty list and false, t is true,
;; and a string escapes only " and \.
(define (put-sexp x p)
  (cond
    [(or (null? x) (eq? x #f)) (put-string p "nil")]
    [(eq? x #t) (put-string p "t")]
    [(string? x)
     (put-char p #\")
     (string-for-each (lambda (c) (when (memv c '(#\" #\\)) (put-char p #\\)) (put-char p c)) x)
     (put-char p #\")]
    [(symbol? x) (put-string p (symbol->string x))]
    [(and (integer? x) (exact? x)) (put-string p (number->string x))]
    [(real? x) (put-string p (number->string (inexact x)))]
    [(list? x)
     (put-char p #\()
     (let loop ([x x])
       (unless (null? x)
         (put-sexp (car x) p)
         (unless (null? (cdr x)) (put-char p #\space))
         (loop (cdr x))))
     (put-char p #\))]
    [else (put-sexp (written x) p)]))

;; User threads print too, so one message goes out at a time, and no interrupt
;; stops a message halfway.
(define send-lock (and (threaded?) (make-mutex)))

(define (send msg)
  (let* ([bv (string->utf8 (call-with-string-output-port (lambda (p) (put-sexp msg p))))]
         [n (number->string (bytevector-length bv) 16)])
    (when (> (bytevector-length bv) #xFFFFFF)
      (errorf 'send "the message is ~a bytes, more than the ~a that Swank allows" (bytevector-length bv) #xFFFFFF))
    (with-interrupts-disabled
      (when send-lock (mutex-acquire send-lock))
      (put-bytevector protocol-out (string->utf8 (string-append (make-string (- 6 (string-length n)) #\0) n)))
      (put-bytevector protocol-out bv)
      (flush-output-port protocol-out)
      (when send-lock (mutex-release send-lock)))))

(define (written x)
  (parameterize ([print-gensym #f]) (call-with-string-output-port (lambda (p) (write x p)))))

;;; Output. What the user's code prints goes to the REPL as :write-string.

(define user-out
  (parameterize ([custom-port-buffer-size 4096])
    (make-custom-textual-output-port "zparen"
      (lambda (s start n)
        (when (> n 0) (send (list ':write-string (substring s start (+ start n)))))
        n)
      #f #f #f)))

(define (flush-user-output) (flush-output-port user-out))

;;; The project. Chez runs in the project folder. Its libraries can also live in
;;; src/ and lib/, and in .akku/lib when Akku installs the project's packages.

;; The folders go in even when missing, so one made later is searched too.
(library-directories
  (append (library-directories) (map (lambda (d) (cons d d)) '("src" "lib" ".akku/lib"))))

(define (read-all path)
  (guard (c [#t '()])
    (call-with-input-file path
      (lambda (p) (let loop ([acc '()]) (let ([x (read p)]) (if (eof-object? x) (reverse acc) (loop (cons x acc)))))))))

(define (string-contains? s part)
  (let ([n (string-length s)] [k (string-length part)])
    (let loop ([i 0]) (and (<= (+ i k) n) (or (string=? (substring s i (+ i k)) part) (loop (+ i 1)))))))

;; The version Akku.lock fixes for a package, from its archive's file name,
;; such as chez-srfi_0.0.0-akku.291.5219353_repack.tar.xz, or "git" and the
;; commit for a package from git. Empty when the lock does not name it.
(define (locked-version lock name)
  (define (field entry key)
    (let ([f (find (lambda (x) (and (pair? x) (eq? (car x) key))) entry)]) (and f (pair? (cdr f)) f)))
  (define (after-last s ch)
    (let loop ([i (- (string-length s) 1)]) (cond [(< i 0) s] [(char=? (string-ref s i) ch) (substring s (+ i 1) (string-length s))] [else (loop (- i 1))])))
  (define (drop-suffix s suffix)
    (let ([n (string-length s)] [k (string-length suffix)])
      (if (and (>= n k) (string=? (substring s (- n k) n) suffix)) (substring s 0 (- n k)) s)))
  (define (archive-version url)
    (let* ([file (after-last url #\/)]
           [base (fold-left drop-suffix file '(".tar.xz" ".tar.gz" ".tgz" ".tar.bz2" ".zip" "_repack"))])
      (if (string=? base file) "" (after-last base #\_))))
  (let* ([projects (find (lambda (f) (and (pair? f) (eq? (car f) 'projects))) lock)]
         [entry (and projects (find (lambda (e) (let ([n (field e 'name)]) (and n (equal? (cadr n) name)))) (cdr projects)))]
         [location (and entry (field entry 'location))]
         [where (and location (find pair? (cdr location)))])
    (cond [(and where (eq? (car where) 'url) (string? (cadr where))) (archive-version (cadr where))]
          [(and where (eq? (car where) 'git))
           (let ([rev (field entry 'revision)])
             (if (and rev (string? (cadr rev))) (string-append "git " (substring (cadr rev) 0 (min 7 (string-length (cadr rev))))) "git"))]
          [else ""])))

;; The packages Akku.manifest depends on. A package counts as installed when
;; Akku.lock names it and .akku/lib exists.
(define (dependency-info root . _)
  (let* ([forms (read-all (string-append root "/Akku.manifest"))]
         [package (find (lambda (f) (and (pair? f) (eq? (car f) 'akku-package))) forms)]
         [entries (if package
                      (apply append (map cdr (filter (lambda (e) (and (pair? e) (memq (car e) '(depends depends/dev)))) (cdr package))))
                      '())]
         [lock (let ([f (string-append root "/Akku.lock")]) (if (file-exists? f) (read-file f) ""))]
         [lock-forms (read-all (string-append root "/Akku.lock"))]
         [lib? (file-directory? (string-append root "/.akku/lib"))])
    (map (lambda (d)
           (let ([name (if (pair? d) (car d) d)])
             (list ':name (cond [(symbol? name) (symbol->string name)] [(string? name) name] [else (format "~s" name)])
                   ':version (if (and (pair? d) (pair? (cdr d)) (string? (cadr d))) (cadr d) "")
                   ':source "akku"
                   ':installed (and lib? (string-contains? lock (written name)))
                   ':loaded #f
                   ':installed-version (if lib? (locked-version lock-forms name) "")
                   ':problem "")))
         entries)))

;;; The environment user code runs in, a fresh copy of (chezscheme).

(define env (copy-environment (scheme-environment) #t))

;; With debug code on, each procedure made by define records its name and its
;; arguments as a continuation attachment. Chez keeps no frame for a tail call
;; and no dead variable, so its own stack shows too little to debug. A tail call
;; replaces the caller's attachment, so loops still run in constant space.
(define debug-forms
  '((import (rename (only (chezscheme) define) (define %zparen-define)))
      (define-syntax %zparen-args
        (syntax-rules ()
          [(_ ()) '()]
          [(_ (a . r)) (cons a (%zparen-args r))]
          [(_ r) (list r)]))
      (define-syntax define
        (syntax-rules ()
          [(_ (name . formals) body0 body ...)
           (%zparen-define name
             (lambda formals
               (#%$call-setting-continuation-attachment
                 (vector '%zparen-frame 'name 'formals (%zparen-args formals))
                 (lambda () body0 body ...))))]
          [(_ name expr) (%zparen-define name expr)]
          [(_ name) (%zparen-define name)]))))

(define (install-debug-code!) (for-each (lambda (form) (eval form env)) debug-forms))
(when debug-code? (install-debug-code!))

;; A top-level import of (rnrs) or (chezscheme) brings back their define. The
;; debug define goes back in then, unless the import brought a define of its own.
(define plain-env (copy-environment (scheme-environment) #t))
(define (expansion-text form e)
  (parameterize ([print-gensym #f] [interaction-environment e]) (format "~s" (expand form e))))
(define (plain-define?)
  (let ([probe '(define (%zparen-probe x) x)])
    (guard (c [#t #f]) (string=? (expansion-text probe env) (expansion-text probe plain-env)))))

;; Evaluates FORM, whose datum is DATUM, as user code.
(define (user-eval form datum)
  (call-with-values (lambda () (eval form env))
    (lambda vals
      (when (and debug-code? (pair? datum) (eq? (car datum) 'import) (plain-define?))
        (install-debug-code!))
      (apply values vals))))

(define (internal-name? s)
  (let ([n (symbol->string s)])
    (and (>= (string-length n) 7) (string=? (substring n 0 7) "%zparen"))))

;; The frames of the procedures running now, innermost first, each the vector
;; (tag name formals arguments).
(define (current-frames)
  (if current-attachments
      (filter (lambda (a) (and (vector? a) (= (vector-length a) 4) (eq? (vector-ref a 0) '%zparen-frame)))
              (current-attachments))
      '()))

(define (flat-formals formals)
  (cond [(null? formals) '()]
        [(pair? formals) (cons (car formals) (flat-formals (cdr formals)))]
        [else (list formals)]))

(define (frame-call f) (written (cons (vector-ref f 1) (vector-ref f 3))))

;;; Reading and evaluating source text.

;; Where each top-level definition was read from: name -> list of (file-or-buffer offset).
(define definitions (make-eq-hashtable))

(define (defined-name form)
  (and (pair? form) (pair? (cdr form))
       (memq (car form) '(define define-syntax define-record-type define-integrable))
       (let ([target (cadr form)])
         (cond [(symbol? target) target]
               [(and (pair? target) (symbol? (car target))) (car target)]
               [else #f]))))

(define (note-definition! name where offset)
  (hashtable-update! definitions name
    (lambda (old) (cons (list where offset) (filter (lambda (d) (not (equal? (car d) where))) old)))
    '()))

;; Calls VISIT on each form of TEXT with its offset in TEXT. Annotated forms
;; keep their source, so Chez's inspector knows where each procedure came from.
(define (for-each-form text name visit)
  (let* ([sfd (make-source-file-descriptor name (open-bytevector-input-port (string->utf8 text)))]
         [p (open-input-string text)])
    (let loop ([pos 0])
      (let-values ([(x next) (get-datum/annotations p sfd pos)])
        (unless (eof-object? x)
          (let ([start (if (annotation? x) (source-object-bfp (annotation-source x)) pos)])
            (visit x (if (annotation? x) (annotation-stripped x) x) start))
          (loop next))))))

(define (eval-text text where base)
  (for-each-form text (if (string? where) where "buffer")
    (lambda (form datum offset)
      (let ([name (defined-name datum)])
        (when name (note-definition! name where (+ base offset))))
      (user-eval form datum))))

(define (read-file path) (call-with-input-file path get-string-all))

;;; Conditions.

(define (condition-text c)
  (cond [(condition? c) (call-with-string-output-port (lambda (p) (display-condition c p)))]
        [else (format "Non-condition object raised: ~a" (written c))]))

(define (condition-kind c)
  (let ([kinds (if (condition? c)
                   (filter (lambda (n) (not (memq n '(&who &message &irritants &continuation &source &format))))
                           (map (lambda (s) (record-type-name (record-rtd s))) (simple-conditions c)))
                   '())])
    (format "   [Condition of type ~a]" (if (null? kinds) "raise" (car kinds)))))

;;; The debugger. Each level is the condition, its frames, and how to abort
;;; the request that raised it.

(define-record-type level (fields number condition frames abort))
(define levels '())

(define (frames->swank frames)
  (let loop ([fs frames] [i 0])
    (if (null? fs) '()
        (cons (list i (frame-call (car fs)) '(:restartable nil)) (loop (cdr fs) (+ i 1))))))

(define (debugger c abort)
  (let* ([n (+ 1 (length levels))]
         [lvl (make-level n c (current-frames) abort)])
    (flush-user-output)
    (dynamic-wind
      (lambda () (set! levels (cons lvl levels)))
      (lambda ()
        (send (list ':debug 1 n (list (condition-text c) (condition-kind c) '())
                    (list (list "ABORT" (if (= n 1) "Return to the REPL" (format "Return to debug level ~a" (- n 1)))))
                    (frames->swank (level-frames lvl))
                    '()))
        (send (list ':debug-activate 1 n 'nil))
        (let loop () (serve-one) (loop)))
      (lambda ()
        (set! levels (cdr levels))
        (send (list ':debug-return 1 n 'nil))))))

(define (innermost-frame i)
  (and (pair? levels)
       (let ([fs (level-frames (car levels))])
         (and (< -1 i (length fs)) (list-ref fs i)))))

(define (abort-level lvl) (when lvl ((level-abort lvl))))

(define (find-level n) (find (lambda (l) (= (level-number l) n)) levels))

;;; Arguments and documentation.

(define (procedure-formals p)
  (guard (e [#t #f])
    (let ([src (((inspect/object p) 'code) 'source)])
      (and src
           (let ([v (src 'value)])
             (cond [(and (pair? v) (eq? (car v) 'lambda) (pair? (cdr v))) (cadr v)]
                   [(and (pair? v) (eq? (car v) 'case-lambda) (pair? (cdr v)) (pair? (cadr v))) (caadr v)]
                   [else #f]))))))

;; Builtins keep no names for their arguments, only how many they take.
(define (formals-from-arity p)
  (let* ([mask (procedure-arity-mask p)]
         [rest? (< mask 0)]
         [lowest (let loop ([i 0]) (if (or (> i 30) (logbit? i mask)) i (loop (+ i 1))))]
         [highest (if rest? lowest (- (integer-length mask) 1))]
         [arg (lambda (i) (string->symbol (format "arg~a" i)))])
    (let loop ([i highest] [acc (if rest? 'rest '())])
      (if (= i 0) acc
          (loop (- i 1) (cons (if (> i lowest) (string->symbol (format "[arg~a]" i)) (arg i)) acc))))))

(define (lookup name)
  (let ([s (if (symbol? name) name (string->symbol name))])
    (cond [(top-level-bound? s env) (values s 'value (top-level-value s env))]
          ;; top-level-syntax? is true of unbound names too.
          [(memq s (environment-symbols env)) (values s 'syntax #f)]
          [else (values s #f #f)])))

(define (arglist-of name)
  (let-values ([(s kind v) (lookup name)])
    (and (eq? kind 'value) (procedure? v)
         (cons s (or (procedure-formals v) (formals-from-arity v))))))

;; The arglist as text, with argument ARG marked the way swank:autodoc marks it.
(define (arglist-text arglist arg)
  (let* ([written (lambda (x) (if (symbol? x) (symbol->string x) (written x)))]
         [formals (cdr arglist)]
         [fixed (let loop ([f formals]) (if (pair? f) (cons (car f) (loop (cdr f))) '()))]
         [rest (let loop ([f formals]) (if (pair? f) (loop (cdr f)) (and (symbol? f) f)))]
         [mark (lambda (x) (string-append "===> " (written x) " <==="))]
         [target (and arg (if (< arg (length fixed)) arg (and rest (length fixed))))])
    (call-with-string-output-port
      (lambda (p)
        (put-string p "(")
        (put-string p (written (car arglist)))
        (let loop ([f fixed] [i 0])
          (unless (null? f)
            (put-string p " ")
            (put-string p (if (eqv? i target) (mark (car f)) (written (car f))))
            (loop (cdr f) (+ i 1))))
        (when rest
          (put-string p " . ")
          (put-string p (if (eqv? target (length fixed)) (mark rest) (written rest))))
        (put-string p ")")))))

(define (cursor-marker? x)
  (and (symbol? x)
       (let* ([n (symbol->string x)] [k (string-length n)])
         (and (>= k 15) (string=? (substring n (- k 15) k) "%cursor-marker%")))))

;; The lists of FORM that hold the cursor, innermost first.
(define (cursor-path form)
  (cond [(not (pair? form)) #f]
        [(memp cursor-marker? form) (list form)]
        [else (let loop ([xs form])
                (cond [(null? xs) #f]
                      [(cursor-path (car xs)) => (lambda (p) (append p (list form)))]
                      [else (loop (cdr xs))]))]))

(define (index-of pred xs)
  (let loop ([xs xs] [i 0]) (cond [(null? xs) #f] [(pred (car xs)) i] [else (loop (cdr xs) (+ i 1))])))

(define (autodoc form)
  (let loop ([path (or (cursor-path form) '())] [arg-at #t])
    (if (null? path)
        '(:not-available t)
        (let* ([l (car path)]
               [head (and (pair? l) (string? (car l)) (car l))]
               [arglist (and head (arglist-of head))])
          (if arglist
              (let* ([k (or (index-of cursor-marker? l) (index-of (lambda (x) (memq x path)) l))]
                     [arg (and arg-at k (>= k 2) (- k 2))])
                (list (arglist-text arglist arg) 't))
              (loop (cdr path) #f))))))

(define (describe name)
  (let-values ([(s kind v) (lookup name)])
    (case kind
      [(value)
       (if (procedure? v)
           (format "~a is a procedure.~%~a" s (arglist-text (arglist-of s) #f))
           (format "~a is a variable.~%Its value is ~a" s (written v)))]
      [(syntax) (format "~a is syntax." s)]
      [else (format "~a is not defined." s)])))

(define builtin-names
  (let ([h (make-eq-hashtable)])
    (for-each (lambda (s) (hashtable-set! h s #t)) (environment-symbols (scheme-environment)))
    h))

(define core-forms
  '(quote quasiquote lambda case-lambda if set! begin define define-syntax let-syntax letrec-syntax import library))

;; What each name names, as zparen::classify-symbols answers for semantic colors.
(define (classify name)
  (let-values ([(s kind v) (lookup name)])
    (cond [(and (eq? kind 'syntax) (memq s core-forms)) "special"]
          [(eq? kind 'syntax) "macro"]
          [(and (eq? kind 'value) (procedure? v)) "function"]
          [else ""])))

(define (prefix? p s) (and (<= (string-length p) (string-length s)) (string=? p (substring s 0 (string-length p)))))

;; Whether Q occurs in S, ignoring case.
(define (contains? q s)
  (let ([n (string-length q)] [m (string-length s)])
    (let loop ([i 0])
      (and (<= (+ i n) m)
           (or (string-ci=? q (substring s i (+ i n))) (loop (+ i 1)))))))

;; The names that contain QUERY, as Swank's apropos gives them.
(define (apropos query . _)
  (let* ([names (filter (lambda (s) (and (not (internal-name? s)) (contains? query (symbol->string s))))
                        (environment-symbols env))]
         [sorted (sort (lambda (a b) (string<? (symbol->string a) (symbol->string b))) names)])
    (map (lambda (s)
           (let-values ([(s kind v) (lookup s)])
             (list ':designator (symbol->string s)
                   (cond [(eq? kind 'syntax) ':macro]
                         [(procedure? v) ':function]
                         [else ':variable])
                   (if (and (eq? kind 'value) (procedure? v)) (arglist-text (arglist-of s) #f) ':not-documented))))
         (list-head sorted (min 500 (length sorted))))))

(define (completions prefix form)
  (let* ([names (filter (lambda (s) (and (not (internal-name? s)) (prefix? prefix (symbol->string s))))
                        (environment-symbols env))]
         [entries (map (lambda (s)
                         (let-values ([(s kind v) (lookup s)])
                           (let ([label (symbol->string s)])
                             (list label
                                   (cond [(and (eq? kind 'value) (procedure? v)) "-f------"]
                                         [(eq? kind 'value) "b-------"]
                                         [else "-----m--"])
                                   (cond [(memv (string-ref label 0) '(#\$ #\%)) 3]
                                         [(hashtable-ref builtin-names s #f) 2]
                                         [else 1])))))
                       names)]
         [sorted (list-sort (lambda (a b) (or (< (caddr a) (caddr b))
                                              (and (= (caddr a) (caddr b)) (string<? (car a) (car b))))) entries)])
    (let loop ([es sorted] [n 0])
      (if (or (null? es) (= n 80)) '()
          (let* ([e (car es)] [arglist (and (string=? (cadr e) "-f------") (arglist-of (car e)))])
            (cons (append e (list (if arglist (arglist-text arglist #f) 'nil) 'nil))
                  (loop (cdr es) (+ n 1))))))))

;; Chez's expander output, made readable: primitives by their names, and the
;; frame records debug code adds left out.
(define (tidy x)
  (cond
    [(not (pair? x)) x]
    [(and (eq? (car x) '$primitive) (list? x) (<= 2 (length x) 3)) (car (last-pair x))]
    [else
     (let ([x (map tidy x)])
       (cond
         [(and (eq? (car x) '$call-setting-continuation-attachment) (= (length x) 3)
               (pair? (caddr x)) (eq? (car (caddr x)) 'lambda) (pair? (cdr (caddr x))) (null? (cadr (caddr x))))
          (let ([body (cddr (caddr x))]) (if (= (length body) 1) (car body) (cons 'begin body)))]
         [(and (eq? (car x) '$set-top-level-value!) (= (length x) 3)
               (pair? (cadr x)) (eq? (car (cadr x)) 'quote))
          (list 'define (cadr (cadr x)) (caddr x))]
         [(and (eq? (car x) 'begin) (> (length x) 2) (equal? (car (last-pair x)) '(void)))
          (let ([body (cdr (reverse (cdr (reverse x))))]) (if (= (length body) 1) (car body) (cons 'begin body)))]
         [else x]))]))

(define (macroexpand text)
  (let ([x (tidy (expand (read (open-input-string text)) env))])
    (parameterize ([print-gensym #f])
      (call-with-string-output-port (lambda (p) (pretty-print x p))))))

;; Macro stepping, as swank-macrostep answers it: one step of the macro form,
;; and where each macro form in the expansion starts, so the editor can step
;; into it. Chez's expander has no single step, so a step calls the macro's
;; transformer. Core forms, such as let and lambda, have none to call. The
;; editor counts offsets in UTF-16 units.

;; Forms whose insides are data or templates, not code to expand.
(define quoting-forms '(quote quasiquote syntax quasisyntax syntax-rules))

(define (transformer s)
  (and (symbol? s) (equal? (classify s) "macro")
       (let ([t (guard (c [#t #f]) (top-level-syntax s env))]) (and (procedure? t) t))))

(define (utf16-offset text pos)
  (let loop ([i 0] [n pos])
    (if (= i pos) n (loop (+ i 1) (if (> (char->integer (string-ref text i)) #xFFFF) (+ n 1) n)))))

(define (macro-spots text)
  (define (stripped x) (if (annotation? x) (annotation-stripped x) x))
  (let walk ([a (guard (c [#t #f])
                  (let-values ([(a next) (get-datum/annotations
                                          (open-string-input-port text)
                                          (make-source-file-descriptor "expansion" (open-bytevector-input-port (string->utf8 text)))
                                          0)])
                    a))])
    (let ([e (and (annotation? a) (annotation-expression a))])
      (cond
        [(not (and (pair? e) (list? e))) '()]
        [(memq (stripped (car e)) quoting-forms) '()]
        [(transformer (stripped (car e)))
         (cons (list (symbol->string (stripped (car e))) ':macro (utf16-offset text (source-object-bfp (annotation-source a))))
               (apply append (map walk e)))]
        [else (apply append (map walk e))]))))

(define (macrostep text . _)
  (let* ([form (read (open-input-string text))]
         [t (and (pair? form) (transformer (car form)))])
    (if (not t)
        (list ':error "Not a macro form")
        (guard (c [#t (list ':error (condition-text c))])
          (let ([r (t (datum->syntax (eval '(syntax here) env) form))])
            (if (procedure? r)
                (list ':error (format "Chez cannot expand ~a one step" (car form)))
                (let ([expansion (parameterize ([print-gensym #f])
                                   (call-with-string-output-port (lambda (p) (pretty-print (tidy (syntax->datum r)) p))))])
                  (let ([expansion (substring expansion 0 (- (string-length expansion) 1))])
                    (list ':ok expansion (macro-spots expansion))))))))))

;;; Requests.

(define (location where offset)
  (list ':location (if (string? where) (list ':file where) (list ':buffer (cadr where)))
        (list ':position (+ offset 1)) (list ':snippet "")))

(define (read-error-note c offset)
  (list ':message (if (and (message-condition? c) (irritants-condition? c))
                      (apply format #f (condition-message c) (condition-irritants c))
                      (condition-text c))
        ':severity ':read-error
        ':location (location '(buffer "check") offset)))

(define (skip-blank text i)
  (let loop ([i i])
    (cond [(>= i (string-length text)) i]
          [(char-whitespace? (string-ref text i)) (loop (+ i 1))]
          [(char=? (string-ref text i) #\;)
           (let line ([i i]) (if (or (>= i (string-length text)) (char=? (string-ref text i) #\newline)) (loop i) (line (+ i 1))))]
          [else i])))

;; Reads TEXT without evaluating it, for errors in how it is written.
(define (check-text text file)
  (let ([p (open-input-string text)])
    (let loop ()
      (let ([start (skip-blank text (port-position p))])
        (guard (c [#t (list ':compilation-result (list (read-error-note c start)) 'nil 0)])
          (if (eof-object? (read p)) (list ':compilation-result '() 't 0) (loop)))))))

(define (listener-eval input)
  (let ([p (open-input-string input)])
    (let loop ()
      (let ([form (read p)])
        (unless (eof-object? form)
          (call-with-values (lambda () (user-eval form form))
            (lambda vals
              (flush-user-output)
              (for-each (lambda (v)
                          (unless (eq? v (void))
                            (send (list ':write-string (string-append (written v) "\n") ':repl-result))))
                        vals)))
          (loop)))))
  'nil)

(define (eval-and-grab-output text)
  (let* ([o (open-output-string)]
         [form (read (open-input-string text))]
         [vals (call-with-values
                 (lambda () (parameterize ([current-output-port o]) (user-eval form form)))
                 list)]
         [shown (map written (filter (lambda (v) (not (eq? v (void)))) vals))])
    ;; A definition shows its name, as defun does in Common Lisp.
    (list (get-output-string o)
          (cond [(pair? shown) (fold-right (lambda (v acc) (if (string=? acc "") v (string-append v "\n" acc))) "" shown)]
                [(defined-name form) => symbol->string]
                [else "; No value"]))))

(define (compile-string text buffer position file . _)
  (let ([start (let ([p (assq ':position position)]) (if p (- (cadr p) 1) 0))]
        [t0 (real-time)])
    (eval-text text (if (string? file) file (list 'buffer buffer)) start)
    (list ':compilation-result '() 't (/ (- (real-time) t0) 1000.0) 'nil 'nil)))

(define (compile-file path . _)
  (let ([t0 (real-time)])
    (eval-text (read-file path) path 0)
    (list ':compilation-result '() 't (/ (- (real-time) t0) 1000.0) 'nil 'nil)))

(define (load-file path)
  (eval-text (read-file path) path 0)
  "t")

(define (find-definitions name)
  (let ([s (string->symbol name)])
    (map (lambda (d) (list (format "(define ~a)" s) (location (car d) (cadr d))))
         (hashtable-ref definitions s '()))))

(define (frame-locals i)
  (let ([f (innermost-frame i)])
    (list (if f
              (let loop ([names (flat-formals (vector-ref f 2))] [vals (vector-ref f 3)] [id 0])
                (if (or (null? names) (null? vals)) '()
                    (cons (list ':name (symbol->string (car names)) ':id id ':value (written (car vals)))
                          (loop (cdr names) (cdr vals) (+ id 1)))))
              '())
          '())))

(define (eval-in-frame text i . _)
  (let ([f (innermost-frame i)] [form (read (open-input-string text))])
    (written
      (if f
          (apply (eval (list 'lambda (flat-formals (vector-ref f 2)) form) env) (vector-ref f 3))
          (eval form env)))))

(define (backtrace start end)
  (let ([fs (if (pair? levels) (frames->swank (level-frames (car levels))) '())])
    (filter (lambda (f) (and (>= (car f) start) (or (not (integer? end)) (< end 0) (< (car f) end)))) fs)))

(define handlers
  `((swank-repl:listener-eval . ,listener-eval)
    (swank:eval-and-grab-output . ,eval-and-grab-output)
    (swank:compile-string-for-emacs . ,compile-string)
    (swank:compile-file-for-emacs . ,compile-file)
    (swank:load-file . ,load-file)
    (zparen::completions . ,completions)
    (swank:autodoc . ,(lambda (form . _) (autodoc form)))
    (swank:documentation-symbol . ,describe)
    (swank:apropos-list-for-emacs . ,apropos)
    (swank:find-definitions-for-emacs . ,find-definitions)
    (swank:swank-macroexpand-1 . ,macroexpand)
    (swank:swank-macroexpand-all . ,macroexpand)
    (swank-macrostep:macrostep-expand-1 . ,macrostep)
    (swank:backtrace . ,backtrace)
    (swank:frame-locals-and-catch-tags . ,frame-locals)
    (zparen::eval-in-frame-quietly . ,eval-in-frame)
    (swank:invoke-nth-restart-for-emacs . ,(lambda (n i) (abort-level (find-level n)) 'nil))
    (swank:sldb-abort . ,(lambda () (abort-level (and (pair? levels) (car levels))) 'nil))
    (swank:throw-to-toplevel . ,(lambda () (abort-level (and (pair? levels) (car (last-pair levels)))) 'nil))
    (zparen::check-text . ,check-text)
    (zparen::classify-symbols . ,(lambda (names) (map classify names)))
    (zparen::dependency-info . ,dependency-info)
    (swank:connection-info . ,(lambda () (list ':lisp-implementation (list ':type "Chez Scheme" ':version (scheme-version)))))))

;; A request's arguments as Swank writes them: quoted data, nil, and t.
(define (argument x)
  (cond [(and (pair? x) (eq? (car x) 'quote) (pair? (cdr x))) (cadr x)]
        [(eq? x 'nil) '()]
        [(eq? x 't) #t]
        [else x]))

(define (serve-request call id)
  (let ([done #f] [why "Aborted"])
    (define (reply outcome)
      (unless done
        (set! done #t)
        (flush-user-output)
        (guard (c [#t (send (list ':return (list ':abort (condition-text c)) id))])
          (send (list ':return outcome id)))))
    (call/cc
      (lambda (abort)
        (dynamic-wind
          void
          (lambda ()
            (let ([h (and (pair? call) (assq (car call) handlers))])
              (reply
                (if h
                    (list ':ok
                          (with-exception-handler
                            (lambda (c)
                              (if (and (condition? c) (not (serious-condition? c)))
                                  (begin (flush-user-output) (display-condition c user-out) (newline user-out))
                                  (debugger c (lambda () (set! why (condition-text c)) (abort #f)))))
                            (lambda () (apply (cdr h) (map argument (cdr call))))))
                    (list ':abort "unsupported")))))
          ;; A request left by an abort, its own or an outer one, still gets its reply.
          (lambda () (reply (list ':abort why))))))))

;;; Incoming messages. With threads, a reader thread takes each message as it
;;; comes, so :emacs-interrupt reaches an evaluation that is still running.

(define-condition-type &interrupt &serious make-interrupt-condition interrupt-condition?)
(define interrupt-pending #f)
(define stdin-closed #f)
(define next-message recv)

(when (threaded?)
  (let ([lock (make-mutex)] [ready (make-condition)] [queue '()])
    (fork-thread
      (lambda ()
        (let loop ()
          (let ([m (recv)])
            (with-mutex lock
              (cond [(eof-object? m) (set! stdin-closed #t)]
                    [(and (pair? m) (eq? (car m) ':emacs-interrupt)) (set! interrupt-pending #t)]
                    [else (set! queue (append queue (list m)))])
              (condition-signal ready))
            (unless (eof-object? m) (loop))))))
    (set! next-message
      (lambda ()
        (with-mutex lock
          (let wait ()
            (cond [(pair? queue) (let ([m (car queue)]) (set! queue (cdr queue)) m)]
                  [stdin-closed (eof-object)]
                  [else (condition-wait ready lock) (wait)])))))
    (timer-interrupt-handler
      (lambda ()
        (set-timer 10000)
        ;; Only the main thread can end the process, so a closed stdin ends a running evaluation too.
        (when stdin-closed (exit 0))
        (when interrupt-pending
          (set! interrupt-pending #f)
          (raise-continuable (condition (make-interrupt-condition) (make-message-condition "Interrupted"))))))
    (set-timer 10000)))

(define (serve-one)
  (let ([m (next-message)])
    (when (eof-object? m) (exit 0))
    (when (and (pair? m) (eq? (car m) ':emacs-rex) (= (length m) 5))
      ;; An interrupt that came while nothing ran is for no evaluation.
      (set! interrupt-pending #f)
      (serve-request (cadr m) (list-ref m 4)))))

(let ()
  ;; One form, so it is read before user code gets the interaction environment.
  (current-input-port (open-input-string ""))
  (console-input-port (current-input-port))
  (current-output-port user-out)
  (console-output-port user-out)
  (current-error-port user-out)
  (interaction-environment env)
  (let main ()
    (call/cc
      (lambda (k)
        (with-exception-handler
          (lambda (c) (display-condition c (console-error-port)) (newline (console-error-port)) (k #f))
          (lambda () (let loop () (serve-one) (loop))))))
    (main)))
