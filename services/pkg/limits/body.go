// Package limits holds request-size guards shared by the Go services.
package limits

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"sync/atomic"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// DefaultMaxBody is the request body cap when a service sets none: 1 MiB
// covers every JSON body the UI sends (the YAML editors post at most a few
// hundred KB).
const DefaultMaxBody = 1 << 20

// MaxBody caps every request body at n bytes with http.MaxBytesReader: a read
// past the limit fails with *http.MaxBytesError and the connection is closed
// after the response, so an oversized or endless body cannot hold memory or a
// handler goroutine (second review M30). A handler that answers an error
// after such a read answers 413 with the cap in its detail, whatever status
// it wrote, unless it wrote 413 itself.
func MaxBody(n int64) func(http.Handler) http.Handler {
	if n <= 0 {
		n = DefaultMaxBody
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Body == nil || r.Body == http.NoBody {
				next.ServeHTTP(w, r)
				return
			}
			body := &cappedBody{ReadCloser: http.MaxBytesReader(w, r.Body, n)}
			r.Body = body
			next.ServeHTTP(&cappedAnswer{ResponseWriter: w, body: body, limit: n}, r)
		})
	}
}

// TooLarge reports whether err came from a body that exceeded MaxBody.
func TooLarge(err error) bool {
	var mbe *http.MaxBytesError
	return errors.As(err, &mbe)
}

// TooLargeDetail is the detail of the 413 for a body past n bytes, in the
// gateway's words for its own.
func TooLargeDetail(n int64) string {
	switch {
	case n%(1<<20) == 0:
		return fmt.Sprintf("The request body is larger than %d MiB, the most this address takes", n>>20)
	case n%(1<<10) == 0:
		return fmt.Sprintf("The request body is larger than %d KiB, the most this address takes", n>>10)
	}
	return fmt.Sprintf("The request body is larger than %d bytes, the most this address takes", n)
}

// cappedBody notes that a read went past the cap.
type cappedBody struct {
	io.ReadCloser
	past atomic.Bool
}

func (b *cappedBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if TooLarge(err) {
		b.past.Store(true)
	}
	return n, err
}

// cappedAnswer turns an error status written after a read past the cap into
// the 413 and leaves out what the handler writes after it.
type cappedAnswer struct {
	http.ResponseWriter
	body     *cappedBody
	limit    int64
	wrote    bool
	replaced bool
}

func (a *cappedAnswer) WriteHeader(code int) {
	if a.wrote {
		if !a.replaced {
			a.ResponseWriter.WriteHeader(code)
		}
		return
	}
	a.wrote = true
	if code >= http.StatusBadRequest && code != http.StatusRequestEntityTooLarge && a.body.past.Load() {
		a.replaced = true
		a.Header().Del("Content-Length")
		response.Error(a.ResponseWriter, http.StatusRequestEntityTooLarge, TooLargeDetail(a.limit))
		return
	}
	a.ResponseWriter.WriteHeader(code)
}

func (a *cappedAnswer) Write(b []byte) (int, error) {
	if !a.wrote {
		a.WriteHeader(http.StatusOK)
	}
	if a.replaced {
		return len(b), nil
	}
	return a.ResponseWriter.Write(b)
}

// Flush keeps event streams flushing.
func (a *cappedAnswer) Flush() {
	if f, ok := a.ResponseWriter.(http.Flusher); ok {
		if !a.wrote {
			a.WriteHeader(http.StatusOK)
		}
		f.Flush()
	}
}

// Hijack keeps a connection a handler takes over working.
func (a *cappedAnswer) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	hj, ok := a.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, http.ErrNotSupported
	}
	return hj.Hijack()
}

// Unwrap is for http.ResponseController.
func (a *cappedAnswer) Unwrap() http.ResponseWriter { return a.ResponseWriter }
