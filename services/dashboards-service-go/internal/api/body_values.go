package api

// What a request costs in memory follows the values it decodes more than its bytes: a mebibyte of `0` or `{}` decodes
// into hundreds of MB. So a request that may hold much (holdsMuch) takes one of maxHeavyAtOnce places before anything of
// it is read, a write's body has its values counted before anything decodes them, and the values decoded at one time, of
// bodies and of stored dashboards, are bounded over all requests. The turns are taken in one order, the place, the
// body's values, the stored dashboard's, so no two requests wait for each other. A scan of the dashboard files takes the
// body's values too, for one file at a time (fileTurn).

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/semaphore"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/provision"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

const (
	// maxBodyValues is the most values one body may hold. The largest Grafana file of the importer's tests holds 12 580
	// (24 787 as the dashboard it imports into is saved back) and the densest 88 a KiB, about 90 000 in the mebibyte a body
	// may be.
	maxBodyValues = 100_000
	// maxValuesAtOnce is the most values of all the requests being handled.
	maxValuesAtOnce = 100_000
	// maxHeavyAtOnce is the most requests that may hold much handled at once.
	maxHeavyAtOnce = 8
	smallBody      = 64 << 10
)

// valuesWait is how long a request waits for all its turns together: under the 10 s the console's requests wait, so
// the person reads that the service is busy.
var valuesWait = 5 * time.Second

// A file's turn is waited for longer than a request's, since no one reads the answer. While a scan holds it the database
// is given less time than a request waits for a turn, so a database that hangs under a scan turns no person away; the
// scan's own CPU time is not counted, or a slow pod would leave the same file undone at every scan.
var (
	fileWait = 30 * time.Second
	fileHold = 3 * time.Second
)

// fileTurn waits for the turn of a dashboard file of values values. release may be called more than once.
func fileTurn(ctx context.Context, values int) (release func(), err error) {
	weight := int64(max(values, 1))
	wait, stop := context.WithTimeout(ctx, fileWait)
	defer stop()
	if err := valueTurns.Acquire(wait, weight); err != nil {
		if ctx.Err() == nil {
			// not a late file: its folder and name are not known yet, so no file after it may be applied
			return nil, fmt.Errorf("no turn for the values of a file within %v", fileWait)
		}
		return nil, err
	}
	return sync.OnceFunc(func() { valueTurns.Release(weight) }), nil
}

// fileDB runs one call of a file's scan on the database in what is left of the file's time (left).
func fileDB(ctx context.Context, left *time.Duration, call func(context.Context) error) error {
	bounded, cancel := context.WithTimeout(ctx, *left)
	defer cancel()
	start := time.Now()
	err := call(bounded)
	*left -= time.Since(start)
	if err != nil && ctx.Err() == nil && bounded.Err() != nil {
		return fmt.Errorf("%w: %w", provision.ErrLate, err)
	}
	return err
}

var (
	heavyPlaces = semaphore.NewWeighted(maxHeavyAtOnce)
	// valueTurns is of the request bodies and storedTurns of the stored dashboards; a request takes them in that order
	valueTurns  = semaphore.NewWeighted(maxValuesAtOnce)
	storedTurns = semaphore.NewWeighted(maxValuesAtOnce)
)

// waitKey is the context's key for what is left of a request's wait (*time.Duration).
type waitKey struct{}

// waitTurn takes weight of turns within what is left of r's wait; false when it did not come in time (answered 503).
func waitTurn(w http.ResponseWriter, r *http.Request, turns *semaphore.Weighted, weight int64) bool {
	left, _ := r.Context().Value(waitKey{}).(*time.Duration)
	if turns.TryAcquire(weight) {
		return true
	}
	start := time.Now()
	ctx, cancel := context.WithTimeout(r.Context(), *left)
	defer cancel()
	err := turns.Acquire(ctx, weight)
	*left -= time.Since(start)
	if err != nil {
		w.Header().Set("Retry-After", "5")
		writeError(w, http.StatusServiceUnavailable, "dashboards-service is busy with other large requests: try again")
		return false
	}
	return true
}

// holdsMuch is whether r may hold much whatever its own size: a large body or one of unstated length, or a route that
// works on a whole stored dashboard or on a file it reads itself.
func holdsMuch(r *http.Request) bool {
	switch {
	case r.Method == http.MethodGet:
		return strings.HasSuffix(r.URL.Path, "/export")
	case r.Method == http.MethodPatch:
		return true
	case r.Method == http.MethodPost && (strings.HasSuffix(r.URL.Path, "/restore") || strings.HasSuffix(r.URL.Path, "/import/grafana-com")):
		return true
	case r.Method == http.MethodPost || r.Method == http.MethodPut:
		return r.ContentLength < 0 || r.ContentLength >= smallBody
	}
	return false
}

// storedTurn waits for the turn of v, a stored document the request is about to work on, by the values it holds; false
// when none came in time (answered).
func storedTurn(w http.ResponseWriter, r *http.Request, v any) (release func(), ok bool) {
	values := 0
	if model.Encoded(v, func(data []byte) { values = jsonValues(data) }) != nil {
		return func() {}, true // the handler meets the same failure
	}
	weight := int64(min(max(values, 1), maxValuesAtOnce))
	if !waitTurn(w, r, storedTurns, weight) {
		return nil, false
	}
	return func() { storedTurns.Release(weight) }, true
}

// numberPastRange is a body's number that no 64-bit float holds.
type numberPastRange struct{ number string }

func (e numberPastRange) Error() string {
	return fmt.Sprintf("The number %s is past the range of a 64-bit float (about ±1.8e308, and no smaller than 5e-324)", e.number)
}

// tooManyValues reads as a body past its cap (limits.TooLarge), with words of its own (bodyTooLargeDetail).
type tooManyValues struct{ past *http.MaxBytesError }

func (e tooManyValues) Error() string {
	return fmt.Sprintf("The request body holds more than %d JSON values, the most one request may", maxBodyValues)
}

func (e tooManyValues) Unwrap() error { return e.past }

// bodyTooLargeDetail is the answer of a body that limits.TooLarge refused.
func bodyTooLargeDetail(err error, capBytes int64) string {
	var many tooManyValues
	if errors.As(err, &many) {
		return many.Error()
	}
	return limits.TooLargeDetail(capBytes)
}

// jsonValues counts the values of data without decoding it: the commas and the openings of objects and arrays outside
// strings (counting objects alone would let a body of 0 or null through).
func jsonValues(data []byte) int {
	n, inString := 0, false
	for i := 0; i < len(data); i++ {
		switch b := data[i]; {
		case inString:
			if b == '\\' {
				i++
			} else if b == '"' {
				inString = false
			}
		case b == '"':
			inString = true
		case b == ',' || b == '{' || b == '[':
			n++
		}
	}
	return n
}

type failedRead struct{ err error }

func (f failedRead) Read([]byte) (int, error) { return 0, f.err }

// boundedValues gives a request that may hold much its place before anything of it is read, holds the bodies of the
// writes to maxBodyValues each and maxValuesAtOnce together, and refuses a number out of range.
func boundedValues(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		left := valuesWait
		r = r.WithContext(context.WithValue(r.Context(), waitKey{}, &left))
		if holdsMuch(r) {
			if !waitTurn(w, r, heavyPlaces, 1) {
				return
			}
			defer heavyPlaces.Release(1)
		}
		if (r.Method != http.MethodPost && r.Method != http.MethodPut && r.Method != http.MethodPatch) || r.Body == nil || r.Body == http.NoBody {
			next.ServeHTTP(w, r)
			return
		}
		// refuse hands the handler the failure alone, never what was read: a JSON value that ends before it would
		// be decoded
		refuse := func(err error) {
			r.Body = io.NopCloser(failedRead{err})
			next.ServeHTTP(w, r)
		}
		data, err := io.ReadAll(r.Body) // at most the server's body cap
		if err != nil {
			refuse(err)
			return
		}
		n := jsonValues(data)
		if n > maxBodyValues {
			refuse(tooManyValues{&http.MaxBytesError{Limit: int64(len(data))}})
			return
		}
		if number, bad := model.NumberPastRange(data); bad {
			refuse(numberPastRange{number})
			return
		}
		weight := int64(max(n, 1))
		if !waitTurn(w, r, valueTurns, weight) {
			return
		}
		defer valueTurns.Release(weight)
		r.Body = io.NopCloser(bytes.NewReader(data))
		next.ServeHTTP(w, r)
	})
}
