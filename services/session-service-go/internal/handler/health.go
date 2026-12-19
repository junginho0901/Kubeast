package handler

import (
	"context"
	"log/slog"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// pinger is the database pool as /health asks it: *pgxpool.Pool.
type pinger interface {
	Ping(ctx context.Context) error
}

// HealthHandler handles health check endpoints.
type HealthHandler struct {
	pool pinger
	// down is whether the last ping failed, so a database that stays down is logged once, not at each poll.
	down atomic.Bool
}

// NewHealthHandler creates a new HealthHandler.
func NewHealthHandler(pool pinger) *HealthHandler {
	return &HealthHandler{pool: pool}
}

// Root handles GET /
func (h *HealthHandler) Root(w http.ResponseWriter, r *http.Request) {
	response.JSON(w, http.StatusOK, map[string]string{
		"service": "session-service",
		"version": "1.0.0",
		"status":  "healthy",
	})
}

// Health handles GET /health
func (h *HealthHandler) Health(w http.ResponseWriter, r *http.Request) {
	dbStatus := "disconnected"

	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()

	if err := h.pool.Ping(ctx); err == nil {
		dbStatus = "connected"
		h.down.Store(false)
	} else {
		// /health takes no sign-in, and a driver's error names the database host, user and name: the answer
		// says "error" and the text goes to the log.
		dbStatus = "error"
		// a caller that left (r.Context() ended) says nothing of the database
		if r.Context().Err() == nil && !h.down.Swap(true) {
			slog.Warn("health: database ping failed", "error", err)
		}
	}

	status := "healthy"
	if dbStatus != "connected" {
		status = "degraded"
	}

	response.JSON(w, http.StatusOK, map[string]string{
		"status":   status,
		"database": dbStatus,
	})
}
