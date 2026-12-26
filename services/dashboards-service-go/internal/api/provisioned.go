package api

// A dashboard kept from files (store.Provision) takes no change from a person: an update, a patch and a restore of it
// answer 409 dashboard_provisioned, and so does a delete while its file is there. It is read, copied, annotated, starred
// and, from the trash, brought back as any other.

import (
	"fmt"
	"net/http"
	"slices"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// provisionedMark is what an answer says of a dashboard kept from files. Missing: its file is gone, so it can be deleted.
type provisionedMark struct {
	Source  string `json:"source"`
	Missing bool   `json:"missing"`
}

// sourceGone says whether the row's file is gone: not found by the last scans, or of a source this pod's settings do not
// name. The answers and the delete ask it alike.
func (a *API) sourceGone(p *store.Provision) bool {
	return p.Missing || !slices.Contains(a.Sources, p.Source)
}

func (a *API) provisionedOf(p *store.Provision) *provisionedMark {
	if p == nil {
		return nil
	}
	return &provisionedMark{Source: p.Source, Missing: a.sourceGone(p)}
}

// provisionedRefusal is the refusal of a change of a dashboard kept from files. The source is named to who reads the
// dashboard's cluster alone; the audit row holds it either way.
func provisionedRefusal(p auth.TokenPayload, cluster string, from *store.Provision) *refusal {
	source := ""
	if readsVersionOf(p, cluster) {
		source = fmt.Sprintf(" of the source %q", from.Source)
	}
	return &refusal{http.StatusConflict, errProvisioned,
		"The dashboard is kept from the files" + source + ": change the file, or save a copy. It can be deleted once its file is gone",
		map[string]any{"provision_source": from.Source}}
}

// refuseProvisioned answers that refusal, with its row, when current is kept from files, and says whether it did.
func refuseProvisioned(w http.ResponseWriter, p auth.TokenPayload, row *write, current store.Dashboard) bool {
	if current.Provision == nil {
		return false
	}
	e := provisionedRefusal(p, current.Doc.Metadata.Scope.Cluster, current.Provision)
	row.fail(w, e.status, e.code, e.detail, e.after)
	return true
}
