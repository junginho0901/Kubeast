package helm

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

// A stored chart's values schema is text its author wrote: upgrading its values fetches nothing it names.
func TestUpgradeValuesFetchesNothingAChartSchemaNames(t *testing.T) {
	var asked atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked.Add(1)
		_, _ = w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	f := newHelmFixture(t)
	rel, err := f.store.Get(testRelease, 2)
	if err != nil {
		t.Fatal(err)
	}
	rel.Chart.Schema = []byte(`{"$ref":"` + srv.URL + `/s.json"}`)
	if err := f.store.Update(rel); err != nil {
		t.Fatal(err)
	}
	_, err = f.svc.UpgradeValues(identity("admin"), testNS, testRelease, "a: 1", true)
	if asked.Load() != 0 {
		t.Errorf("the schema's address was asked %d times", asked.Load())
	}
	if err == nil || !strings.Contains(err.Error(), "values don't meet the specifications of the schema") {
		t.Errorf("error %v", err)
	}
}
