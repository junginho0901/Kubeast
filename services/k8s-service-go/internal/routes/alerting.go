package routes

import (
	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/pkg/jsonbody"
)

// RegisterAlertEngine attaches the API of Kubeast's own alert engine, which main.go mounts only with alerting.mode c.
// It is not part of RegisterRole: these routes are outside the cluster middleware, and each handler checks the caller's
// grant in every cluster it touches.
func RegisterAlertEngine(r chi.Router, h *handler.Handler) {
	r = r.With(jsonbody.NoFieldsOutside(WriteBodies))

	r.Get("/api/v1/alertengine/rules", h.ListAlertRules)
	r.Post("/api/v1/alertengine/rules", h.CreateAlertRule)
	r.Post("/api/v1/alertengine/rules/preview", h.PreviewAlertRule)
	r.Get("/api/v1/alertengine/rules/{id}", h.GetAlertRule)
	r.Put("/api/v1/alertengine/rules/{id}", h.UpdateAlertRule)
	r.Put("/api/v1/alertengine/rules/{id}/enabled", h.EnableAlertRule)
	r.Delete("/api/v1/alertengine/rules/{id}", h.DeleteAlertRule)

	r.Get("/api/v1/alertengine/instances", h.ListAlertInstances)
	r.Get("/api/v1/alertengine/history", h.ListAlertHistory)
	r.Get("/api/v1/alertengine/status", h.GetAlertEngineStatus)

	r.Get("/api/v1/alertengine/silences", h.ListEngineSilences)
	r.Post("/api/v1/alertengine/silences", h.CreateEngineSilence)
	r.Delete("/api/v1/alertengine/silences/{id}", h.ExpireEngineSilence)

	r.Get("/api/v1/alertengine/contact-points", h.ListContactPoints)
	r.Post("/api/v1/alertengine/contact-points", h.CreateContactPoint)
	r.Put("/api/v1/alertengine/contact-points/{id}", h.UpdateContactPoint)
	r.Delete("/api/v1/alertengine/contact-points/{id}", h.DeleteContactPoint)
	r.Post("/api/v1/alertengine/contact-points/{id}/test", h.TestContactPoint)
	r.Get("/api/v1/alertengine/policy", h.GetNotificationPolicy)
	r.Put("/api/v1/alertengine/policy", h.PutNotificationPolicy)
}
