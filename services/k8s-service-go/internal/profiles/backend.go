package profiles

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/readroom"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// backend is one kind of profile store, bound to the place a read goes to. matchers are the label conditions of the
// selector, the scope's first; typeID is the read's profile type, "" where the read names none.
type backend interface {
	types(ctx context.Context, start, end time.Time) ([]ProfileType, error)
	labelNames(ctx context.Context, matchers []string, typeID string, start, end time.Time) ([]string, error)
	labelValues(ctx context.Context, matchers []string, typeID, label string, start, end time.Time) ([]string, error)
	// ready: ErrNotServed is a store that answers but has no such check, which counts as ready.
	ready(ctx context.Context) error
	// flame also says whether the store cut the graph. exact asks for the whole graph, for sums; Pyroscope cannot tell
	// and answers what it has.
	flame(ctx context.Context, matchers []string, typeID string, start, end time.Time, maxNodes int, exact bool) (flamebearer, bool, error)
	split(ctx context.Context, matchers []string, typeID, by string, start, end time.Time) (splitSums, error)
}

// splitSums is a profile split by a label, before the values are ranked.
type splitSums struct {
	// units is the unit the store names, "" where the profile type's holds.
	units  string
	values map[string]float64
	whole  float64
	// more says the store left values out of an answer it cut at its limit.
	more bool
	// noTotals says the store cannot split a profile. listed are then the label's values under the read's conditions,
	// nil where they are still to be read with the label list.
	noTotals bool
	listed   []string
}

// backends makes the backend of each kind of profile store.
var backends = map[string]func(reader) backend{
	KindPyroscope: func(rd reader) backend { return pyroscope{rd} },
	KindParca:     func(rd reader) backend { return parca{rd} },
}

var errBodyTooLarge = fmt.Errorf("profile store: the answer is larger than %d bytes", maxBody)

// selectorText is the selector of the matchers.
func selectorText(matchers []string) string { return "{" + strings.Join(matchers, ",") + "}" }

const (
	maxBody       = 16 << 20
	maxListValues = 500
	// maxMarks is the most { and , outside strings of an answer that is decoded: they bound what decoding builds,
	// which maxBody alone does not ({} is three bytes and a whole row).
	maxMarks = 2_000_000
	// maxTypeID is the longest type ID CheckType takes.
	maxTypeID = 200
)

// overMarks says the JSON has more than limit { and , outside its strings. It allocates nothing and stops there.
func overMarks(body []byte, limit int) bool {
	marks, quoted := 0, false
	for i := 0; i < len(body); i++ {
		switch c := body[i]; {
		case quoted && c == '\\':
			i++
		case c == '"':
			quoted = !quoted
		case !quoted && (c == '{' || c == ','):
			if marks++; marks > limit {
				return true
			}
		}
	}
	return false
}

func timedOut(err error) bool {
	var te interface{ Timeout() bool }
	return errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &te) && te.Timeout())
}

// message is the start of a failed answer's body: the store's addresses hidden before the text is cut.
func message(body []byte) string {
	msg := response.Answer(strings.TrimSpace(string(body[:min(len(body), 4096)])))
	if len(msg) > 300 {
		msg = strings.ToValidUTF8(msg[:300], "")
	}
	return msg
}

// answer is what a store answered, before its meaning is read.
type answer struct {
	status int
	header http.Header
	body   []byte
}

// send sends req to the store with its credentials and answers what came back, at most maxBody bytes of body. What a
// status means is the caller's.
func (rd reader) send(ctx context.Context, req *http.Request) (answer, error) {
	req.Header.Set("Accept", "application/json")
	if rd.auth != "" {
		req.Header.Set("Authorization", rd.auth)
	}
	if rd.tenant != "" {
		req.Header.Set("X-Scope-OrgID", rd.tenant)
	}
	resp, err := rd.client.Do(req.WithContext(ctx))
	if err != nil {
		if timedOut(err) {
			return answer{}, ErrTimeout
		}
		return answer{}, fmt.Errorf("profile store: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(readroom.Body(ctx, resp.Body), maxBody+1))
	if err != nil {
		if timedOut(err) {
			return answer{}, ErrTimeout
		}
		return answer{}, fmt.Errorf("profile store: %w", err)
	}
	if len(body) > maxBody {
		return answer{}, errBodyTooLarge
	}
	return answer{resp.StatusCode, resp.Header, body}, nil
}
