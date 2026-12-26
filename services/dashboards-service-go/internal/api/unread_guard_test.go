package api

import (
	"context"
	"errors"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// A panel whose library panel is not there is not saved unlinked and empty either.
func TestAPanelWhoseLibraryPanelIsNotThereIsNotSavedEmpty(t *testing.T) {
	hs := newHarness(t)
	l := hs.createLibrary(writer, "shared-cpu", "shared", libPanel("up"))
	id := hs.create(writer, linkedDoc("d1", l.ID, "lp"), "shared").Dashboard.Metadata.ID
	now := hs.get(writer, id).Dashboard
	delete(hs.lib.rows, l.ID)
	now.Spec.Panels["lp"] = model.Panel{Kind: "timeseries"}
	if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": now, "visibility": "shared"}); rec.Code != http.StatusBadRequest {
		t.Fatalf("save = %d %s", rec.Code, rec.Body.String())
	}
}

// A restore brings back the empty panel a version held where a link the caller may not read stands now.
func TestARestoreMayPutAnEmptyPanelWhereAnUnreadLinkStands(t *testing.T) {
	hs := newHarness(t)
	l := hs.createLibrary(writer, "shared-cpu", "shared", libPanel("up"))
	d := doc("d2")
	d.Spec.Panels["lp"] = model.Panel{Kind: "timeseries"}
	d.Spec.Layout.Items = append(d.Spec.Layout.Items, model.LayoutItem{Panel: "lp", X: 12, Y: 8, W: 12, H: 8})
	id := hs.create(otherWriter, d, "shared").Dashboard.Metadata.ID
	now := hs.get(otherWriter, id).Dashboard
	now.Spec.Panels["lp"] = model.Panel{Kind: "timeseries", Library: &model.LibraryRef{ID: l.ID}}
	if rec := hs.do(otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": now, "visibility": "shared"}); rec.Code != http.StatusOK {
		t.Fatalf("link = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(writer, http.MethodPut, "/library-panels/"+l.ID, map[string]any{"name": "shared-cpu", "cluster": "c1", "visibility": "private",
		"panel": libPanel("up"), "version": l.Version}); rec.Code != http.StatusOK {
		t.Fatalf("owner update = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(otherWriter, http.MethodPost, "/"+id+"/versions/1/restore", nil); rec.Code != http.StatusOK {
		t.Fatalf("restore = %d %s", rec.Code, rec.Body.String())
	}
}

type unreadableDashboards struct{ store.Store }

func (unreadableDashboards) Get(context.Context, string) (store.Dashboard, error) {
	return store.Dashboard{}, errors.New("the database is away")
}

// A dashboard that cannot be loaded fails the question: left out, the answer would say no panel reads the metric.
func TestPanelsOfAMetricFailWhenADashboardCannotBeLoaded(t *testing.T) {
	hs := newHarness(t)
	hs.create(writer, docOf("a", "c1", `up`), "shared")
	hs.api.Store = unreadableDashboards{hs.api.Store}
	if code, got := hs.panels(reader, "c1", `up`); code != http.StatusInternalServerError {
		t.Fatalf("%d %v, want 500", code, got)
	}
}
