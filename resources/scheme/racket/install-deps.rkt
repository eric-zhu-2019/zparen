#lang racket/base
;; Installs the packages that the info.rkt in the current folder lists and that
;; Racket does not have yet. ZParen runs it for Install Dependencies.

(require racket/list racket/string racket/system setup/dirs setup/getinfo pkg/lib)

(define info (get-info/full (current-directory)))
(unless info
  (displayln "This folder has no info.rkt.")
  (exit 1))

(define (dep-name d) (if (string? d) d (car d)))
(define wanted
  (remove-duplicates (map dep-name (append (info 'deps (lambda () '())) (info 'build-deps (lambda () '()))))))
(define have
  (append (installed-pkg-names #:scope 'installation)
          (with-handlers ([exn:fail? (lambda (_) '())]) (installed-pkg-names #:scope 'user))))
;; A dependency on "racket" names the Racket version, not a package to install.
(define missing (filter (lambda (n) (not (or (member n have) (equal? n "racket")))) wanted))

(cond
  [(null? missing) (displayln "Every package in info.rkt is installed.")]
  [else
   (printf "Installing ~a\n" (string-join missing ", "))
   (flush-output)
   (define raco (build-path (find-console-bin-dir) (if (eq? (system-type) 'windows) "raco.exe" "raco")))
   (exit (if (apply system* raco "pkg" "install" "--auto" "--skip-installed" missing) 0 1))])
