package auditchain

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

type unreachableSink struct{ *fakeObjects }

func (unreachableSink) GetObject(context.Context, string) ([]byte, error) {
	return nil, errors.New(`Get "https://10.1.2.3:9000/bucket/key?X-Amz-Signature=abc": dial tcp 10.1.2.3:9000: connect: connection refused`)
}

type unreachableReviews struct{ *fakeStore }

func (unreachableReviews) ReviewHashes(context.Context, []string) (map[string][]byte, error) {
	return nil, errors.New(`failed to connect to ` + "`user=kubeast database=kubeast`" + `: 10.1.2.4:5432 (db.internal): dial error: dial tcp 10.1.2.4:5432: connect: connection refused`)
}

// The verification answer says an anchor's check failed and why, not where the sink or the database is.
func TestVerifyAnchorErrorsLeaveOutWhereTheServersAre(t *testing.T) {
	f := chainOf(10)
	objects := newFakeObjects()
	now := time.Date(2026, 10, 8, 0, 5, 0, 0, time.UTC)
	f.reviews = []ReviewHash{{ID: "rev-1", ReviewedAt: now.Add(-time.Hour), Hash: RowHash(Genesis, "snapshot")}}
	if _, err := (&Anchorer{Store: f, Objects: objects, Sink: "archive", Now: func() time.Time { return now }}).AnchorOnce(context.Background(), "system"); err != nil {
		t.Fatal(err)
	}
	for name, v := range map[string]Verifier{
		"sink":     {Store: f, Objects: unreachableSink{objects}, Page: 4},
		"database": {Store: unreachableReviews{f}, Objects: objects, Page: 4},
	} {
		rep, err := v.Verify(context.Background(), 1, 10, true)
		if err != nil || len(rep.Anchors) != 1 {
			t.Fatalf("%s: %v %+v", name, err, rep)
		}
		got := rep.Anchors[0].Error
		if !strings.Contains(got, "server unreachable (connection refused)") || strings.Contains(got, "10.1.2.") || strings.Contains(got, "Signature") || strings.Contains(got, "kubeast") {
			t.Errorf("%s: error = %q", name, got)
		}
	}
}
