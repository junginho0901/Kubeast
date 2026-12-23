package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// ErrQueryLimit is a query the metrics store stopped at one of its own limits (its query timeout, or too many samples
// or series to load): the caller's request, which a shorter range, a longer step or a narrower selector answers.
var ErrQueryLimit = errors.New("the metrics store stopped this query at its limit")

// PromReadLimit is how long the metrics store clients wait for one read (both promHTTP and registeredPromHTTP).
// StoreTimeoutMargin is how much shorter than that the timeout sent to the store is, so the store stops a query and says
// so before this side gives up on it: with the two equal, the client's limit always came first and no limit was ever read.
const (
	PromReadLimit      = 15 * time.Second
	StoreTimeoutMargin = 2 * time.Second
)

// StoreTimeoutCeiling is the longest timeout sent to the store: the clients' limit less the margin, the one place it is
// worked out.
func StoreTimeoutCeiling() time.Duration { return PromReadLimit - StoreTimeoutMargin }

type storeTimeoutKey struct{}

// WithStoreTimeout makes the reads of the query pool made on ctx send the store a timeout of d, at most
// StoreTimeoutCeiling (Prometheus's timeout parameter of /api/v1/query and /api/v1/query_range, which it applies below its
// own query.timeout, 2 minutes by default), so a query too heavy for the store is stopped there and not left to run until
// the client gives up. It also marks the read as the pool's: only a pool read turns a store's limit answer into
// ErrQueryLimit. 0 sends no timeout.
func WithStoreTimeout(ctx context.Context, d time.Duration) context.Context {
	return context.WithValue(ctx, storeTimeoutKey{}, d)
}

// poolRead says whether ctx is a pool read (WithStoreTimeout was called on it).
func poolRead(ctx context.Context) bool {
	_, ok := ctx.Value(storeTimeoutKey{}).(time.Duration)
	return ok
}

// storeTimeout is the timeout to send on ctx: its value cut to StoreTimeoutCeiling, 0 for none.
func storeTimeout(ctx context.Context) time.Duration {
	d, _ := ctx.Value(storeTimeoutKey{}).(time.Duration)
	if d <= 0 {
		return 0
	}
	if ceiling := StoreTimeoutCeiling(); d > ceiling {
		return ceiling
	}
	return d
}

// addStoreTimeout sets params' timeout from the context, in whole seconds, 1 at least.
func addStoreTimeout(ctx context.Context, params url.Values) {
	d := storeTimeout(ctx)
	if d <= 0 {
		return
	}
	secs := int(d / time.Second)
	if secs < 1 {
		secs = 1
	}
	params.Set("timeout", fmt.Sprintf("%ds", secs))
}

// queryLimitError reads a failed answer of the store, for a pool read: a query it stopped at its time limit (503, errorType
// timeout) or past its sample or series limit (422, errorType execution or cost_limit, naming too many samples or series)
// is ErrQueryLimit in words the person can act on, any other answer nil. The status and the type are both read, so a
// 400 that repeats the query's own text is never taken for one.
func queryLimitError(ctx context.Context, status int, body string) error {
	if !poolRead(ctx) {
		return nil
	}
	var answer struct {
		ErrorType string `json:"errorType"`
		Error     string `json:"error"`
	}
	// the body may have been cut: read the fields from the start of the object when it does not parse whole
	if json.Unmarshal([]byte(body), &answer) != nil {
		answer.ErrorType = quotedField(body, "errorType")
		answer.Error = quotedField(body, "error")
	}
	text := strings.ToLower(answer.Error)
	switch {
	case status == http.StatusServiceUnavailable && answer.ErrorType == "timeout":
		return fmt.Errorf("%w: it took longer than the store's time limit. Take a shorter range, a longer step or a narrower selector", ErrQueryLimit)
	case status == http.StatusUnprocessableEntity && (answer.ErrorType == "execution" || answer.ErrorType == "cost_limit") && strings.Contains(text, "too many samples"):
		return fmt.Errorf("%w: it would load too many samples into memory. Take a shorter range, a longer step or a narrower selector", ErrQueryLimit)
	case status == http.StatusUnprocessableEntity && (answer.ErrorType == "execution" || answer.ErrorType == "cost_limit") && strings.Contains(text, "too many series"):
		return fmt.Errorf("%w: it would load too many series into memory. Take a shorter range, a longer step or a narrower selector", ErrQueryLimit)
	}
	return nil
}

// quotedField reads the string value of "name" in a JSON object that may be cut short, "" when it holds none.
func quotedField(body, name string) string {
	i := strings.Index(body, `"`+name+`":"`)
	if i < 0 {
		return ""
	}
	rest := body[i+len(name)+4:]
	if j := strings.Index(rest, `"`); j >= 0 {
		return rest[:j]
	}
	return rest
}

// ReadClock is the clock of the slow-read line, replaced by a test.
var ReadClock = time.Now

// SlowRead is told of each read of the store that was really made (once for the callers that waited on it): how long it
// took, the samples the store said it read (SamplesUnknown when it did not), the series it answered with and how it
// ended: ok, limit (the store's own limit), timeout or error.
type SlowRead func(took time.Duration, samples int64, series int, outcome string)

type slowReadKey struct{}

// WithSlowRead makes the store reads made on ctx tell hook how they went.
func WithSlowRead(ctx context.Context, hook SlowRead) context.Context {
	return context.WithValue(ctx, slowReadKey{}, hook)
}

func observeStoreRead(ctx context.Context, began time.Time, samples int64, series int, err error) {
	hook, _ := ctx.Value(slowReadKey{}).(SlowRead)
	if hook == nil {
		return
	}
	outcome := "ok"
	switch {
	case err == nil:
	case errors.Is(err, ErrQueryLimit):
		outcome = "limit"
	case errors.Is(err, context.DeadlineExceeded) || strings.Contains(err.Error(), "timed out") || strings.Contains(err.Error(), "Client.Timeout"):
		outcome = "timeout"
	default:
		outcome = "error"
	}
	hook(ReadClock().Sub(began), samples, series, outcome)
}
