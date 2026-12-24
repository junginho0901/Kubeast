package profiles

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/readroom"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const (
	maxBody       = 16 << 20
	maxListValues = 500
)

const querierService = "/querier.v1.QuerierService/"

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

func (rd reader) do(ctx context.Context, req *http.Request) ([]byte, error) {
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
			return nil, ErrTimeout
		}
		return nil, fmt.Errorf("profile store: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(readroom.Body(ctx, resp.Body), maxBody+1))
	if err != nil {
		if timedOut(err) {
			return nil, ErrTimeout
		}
		return nil, fmt.Errorf("profile store: %w", err)
	}
	if len(body) > maxBody {
		return nil, fmt.Errorf("profile store: the answer is larger than %d bytes", maxBody)
	}
	switch {
	case resp.StatusCode == http.StatusOK:
		return body, nil
	case resp.StatusCode == http.StatusNotFound:
		return nil, ErrNotServed
	}
	return nil, &StoreError{Status: resp.StatusCode, Body: message(body)}
}

// call posts a JSON body to one of the querier's methods.
func (rd reader) call(ctx context.Context, method string, in interface{}) ([]byte, error) {
	b, _ := json.Marshal(in)
	req, err := http.NewRequest(http.MethodPost, rd.url+querierService+method, bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Connect-Protocol-Version", "1")
	return rd.do(ctx, req)
}

func ms(t time.Time) string { return strconv.FormatInt(t.UnixMilli(), 10) }

// ProfileType is one profile type the store holds.
type ProfileType struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	SampleType string `json:"sampleType,omitempty"`
	SampleUnit string `json:"sampleUnit,omitempty"`
}

// Types lists the profile types of the scope's profiles in a range.
func (s *Store) Types(ctx context.Context, sc Scope, start, end time.Time) ([]ProfileType, error) {
	rd, err := s.at(ctx, sc.Cluster)
	if err != nil {
		return nil, err
	}
	// the type list is the store's, not a series' (Pyroscope's ProfileTypes takes no matcher); it names no label value
	body, err := rd.call(ctx, "ProfileTypes", map[string]string{"start": ms(start), "end": ms(end)})
	if err != nil {
		return nil, err
	}
	var out struct {
		ProfileTypes []struct {
			ID         string `json:"ID"`
			Name       string `json:"name"`
			SampleType string `json:"sampleType"`
			SampleUnit string `json:"sampleUnit"`
		} `json:"profileTypes"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, fmt.Errorf("profile store: unreadable answer: %w", err)
	}
	res := make([]ProfileType, 0, len(out.ProfileTypes))
	for _, t := range out.ProfileTypes {
		res = append(res, ProfileType{ID: t.ID, Name: t.Name, SampleType: t.SampleType, SampleUnit: t.SampleUnit})
	}
	sort.Slice(res, func(i, j int) bool { return res[i].ID < res[j].ID })
	return res, nil
}

// Labels lists the label names of the scope's profiles, or with label set that label's values (at most 500, sorted);
// cut says the store holds more.
func (s *Store) Labels(ctx context.Context, sc Scope, label string, start, end time.Time) (names []string, cut bool, err error) {
	return s.labels(ctx, sc, "", label, start, end)
}

// labels is Labels of the profiles selector matches; empty, those of the whole scope. A selector given here holds the
// scope's own conditions too.
func (s *Store) labels(ctx context.Context, sc Scope, selector, label string, start, end time.Time) (names []string, cut bool, err error) {
	if label != "" && !labelName.MatchString(label) {
		return nil, false, fmt.Errorf("%w: label %q", ErrInvalidRequest, label)
	}
	rd, err := s.at(ctx, sc.Cluster)
	if err != nil {
		return nil, false, err
	}
	if selector == "" {
		selector = s.scopeSelectorOf(rd, sc)
	}
	in := map[string]interface{}{"start": ms(start), "end": ms(end), "matchers": []string{selector}}
	method := "LabelNames"
	if label != "" {
		method, in["name"] = "LabelValues", label
	}
	body, err := rd.call(ctx, method, in)
	if err != nil {
		return nil, false, err
	}
	var out struct {
		Names []string `json:"names"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, false, fmt.Errorf("profile store: unreadable answer: %w", err)
	}
	sort.Strings(out.Names)
	if len(out.Names) > maxListValues {
		out.Names, cut = out.Names[:maxListValues], true
	}
	if out.Names == nil {
		out.Names = []string{}
	}
	return out.Names, cut, nil
}

// Ready asks whether the store answers; true with no error when it does.
func (s *Store) Ready(ctx context.Context, id string) error {
	rd, err := s.at(ctx, id)
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodGet, rd.url+"/ready", nil)
	if err != nil {
		return err
	}
	_, err = rd.do(ctx, req)
	return err
}

// fetch reads the flame graph of a type and selector over a range from the store's /pyroscope/render.
func (s *Store) fetch(ctx context.Context, sc Scope, f Filter, start, end time.Time) (flamebearer, string, error) {
	if err := CheckType(f.Type); err != nil {
		return flamebearer{}, "", err
	}
	rd, err := s.at(ctx, sc.Cluster)
	if err != nil {
		return flamebearer{}, "", err
	}
	sel, err := s.selectorOf(rd, sc, f)
	if err != nil {
		return flamebearer{}, "", err
	}
	query := f.Type + sel
	params := url.Values{"query": {query}, "from": {strconv.FormatInt(start.Unix(), 10)}, "until": {strconv.FormatInt(end.Unix(), 10)}, "format": {"json"}, "maxNodes": {strconv.Itoa(s.cfg.MaxNodes)}}
	req, err := http.NewRequest(http.MethodGet, rd.url+"/pyroscope/render?"+params.Encode(), nil)
	if err != nil {
		return flamebearer{}, "", err
	}
	body, err := rd.do(ctx, req)
	if err != nil {
		return flamebearer{}, query, err
	}
	fb, err := parseRender(body)
	return fb, query, err
}
