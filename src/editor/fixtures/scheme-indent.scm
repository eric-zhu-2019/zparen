;; Indented by Emacs 31.1 scheme-mode (indent-region). The test strips the
;; indentation, reindents with ZParen's Scheme rules, and expects this text back.
(library (geometry points)
  (export make-point point-x distance)
  (import (rnrs))
  (define-record-type point
    (fields x y))
  (define (distance a b)
    (let ([dx (- (point-x a) (point-x b))]
          [dy (- (point-y a) (point-y b))])
      (sqrt (+ (* dx dx)
               (* dy dy)))))
  (define (sum-to n)
    (let loop ([i 0] [acc 0])
      (if (> i n)
          acc
          (loop (+ i 1) (+ acc i)))))
  (define (classify x)
    (cond
     [(< x 0) 'negative]
     [(= x 0)
      'zero]
     [else 'positive]))
  (define (safe-div a b)
    (guard (e [(error? e) #f])
      (/ a b)))
  (define-syntax swap!
    (syntax-rules ()
      [(_ a b)
       (let ([tmp a])
         (set! a b)
         (set! b tmp))]))
  (define (show . xs)
    (for-each (lambda (x)
                (display x)
                (newline))
              xs))
  (define (count-up n)
    (do ([i 0 (+ i 1)])
        ((= i n))
      (display i)))
  (define (tagged x)
    (case x
      [(a b) 'first]
      [else 'other]))
  (define (both)
    (let-values ([(q r) (div-and-mod 7 2)])
      (list q
            r)))
  (define (when-positive x)
    (when (> x 0)
      (display x)
      x))
  (define (strings)
    (string-append "a"
                   "b")))
