package routes

import (
	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
)

// RegisterAlertingCR attaches the rules of the target cluster's PrometheusRule objects, which main.go mounts only with
// alerting.mode b, in the group of the cluster's object routes.
func RegisterAlertingCR(r chi.Router, h *handler.Handler) {
	r = r.With(jsonbody.NoFieldsOutside(WriteBodies))

	// the list reads the metrics store's rules answer, so it takes its turn in the console's room
	r.With(h.ConsoleReadRoom).Get("/api/v1/alerting/rules", h.ListClusterAlertRules)
	r.Get("/api/v1/alerting/rules/{namespace}/{name}", h.GetClusterAlertRule)
	r.Post("/api/v1/alerting/rules/check", h.CheckClusterAlertRule)
	r.Post("/api/v1/alerting/rules/export", h.ExportClusterAlertRule)
	// a save reads the store's rules answer back
	r.With(h.ConsoleReadRoom).Put("/api/v1/alerting/rules/{namespace}/{name}", h.PutClusterAlertRule)
	r.Delete("/api/v1/alerting/rules/{namespace}/{name}", h.DeleteClusterAlertRule)

	r.Get("/api/v1/alerting/receivers", h.ListClusterReceivers)
	r.Put("/api/v1/alerting/receivers/{namespace}/{name}", h.PutClusterReceiver)
	r.Delete("/api/v1/alerting/receivers/{namespace}/{name}", h.DeleteClusterReceiver)
}
