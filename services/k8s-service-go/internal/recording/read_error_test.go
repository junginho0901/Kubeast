package recording

import (
	"strings"
	"testing"
)

// fakeRow is a pgx.Row that gives one stored row to scanRecording.
type fakeRow struct{ lastError *string }

func (f fakeRow) Scan(dest ...any) error {
	for i, d := range dest {
		switch p := d.(type) {
		case *string:
			*p = "x"
		case **string:
			if i == 16 {
				*p = f.lastError
			} else {
				*p = nil
			}
		}
	}
	return nil
}

// A recording's stored last error is read without the address of the store it failed against, whenever it was stored
// (the row keeps the raw text), and what is not a failed call is read as it was.
func TestARecordingsLastErrorIsReadWithoutTheStoresAddress(t *testing.T) {
	stored := `s3 put x/part-00001.cast: operation error S3: PutObject, https response error StatusCode: 0, RequestID: , HostID: , request send failed, Put "http://127.0.0.1:1/rec/x/part-00001.cast?x-id=PutObject": dial tcp 127.0.0.1:1: connect: connection refused`
	r, err := scanRecording(fakeRow{lastError: &stored})
	if err != nil || r.LastError == nil {
		t.Fatal(err, r)
	}
	got := *r.LastError
	if strings.Contains(got, "127.0.0.1") || strings.Contains(got, "/rec/") || !strings.Contains(got, "connection refused") || !strings.HasPrefix(got, "s3 put x/part-00001.cast:") {
		t.Errorf("%q", got)
	}
	lost := "spool file lost; parts uploaded before are kept"
	r, _ = scanRecording(fakeRow{lastError: &lost})
	if *r.LastError != lost {
		t.Errorf("%q", *r.LastError)
	}
	r, _ = scanRecording(fakeRow{})
	if r.LastError != nil {
		t.Errorf("no error became %q", *r.LastError)
	}
}
