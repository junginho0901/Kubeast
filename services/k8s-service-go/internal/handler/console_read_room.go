package handler

import (
	"net/http"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

var consoleReadRefusals = prometheus.NewCounter(prometheus.CounterOpts{
	Name: "kubeast_store_read_refusals_total",
	Help: "Reads of a log, trace, profile or metrics store that k8s-service refused since start-up because no room for " +
		"the answer came in 10 s (503).",
	ConstLabels: prometheus.Labels{"service": "k8s"},
})

// ConsoleReadCollectors are the console's read room's counts, for the registry of a server that serves its routes.
func ConsoleReadCollectors() []prometheus.Collector {
	return []prometheus.Collector{consoleReadRefusals}
}

// consoleFreeBytes is the heap a console read of a store takes without room: log lines of some 5 MiB, a LogQL metric
// answer of 2 MiB or 73,400 samples of PromQL. Reads of that size never wait and are never refused; only the larger
// ones take turns.
const consoleFreeBytes = 16 << 20

// ConsoleReadRoom holds a console route's read of a store to the room the server has, until the answer is written. The
// console server does much besides, so the reads it counts share a quarter of its Go memory limit (half of the query
// pool's share), and past that one read at a time. Unlike the pool's ReadGate it takes nothing before the store is
// asked: room is taken as an answer proves larger than consoleFreeBytes, and a read that waited queryPoolGateWait for
// it is answered 503.
func (h *Handler) ConsoleReadRoom(next http.Handler) http.Handler {
	h.consoleGateOnce.Do(func() { h.consoleGate = newByteGate(inFlightBudget() / 2) })
	return h.consoleGate.lazyMiddleware(queryPoolGateWait, consoleFreeBytes, next)
}

func (g *byteGate) lazyMiddleware(wait time.Duration, free int64, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		payload, _ := auth.FromContext(r.Context())
		res := &reservation{g: g, person: payload.UserID}
		defer res.release()
		serveInRoom(&gateRoom{r: res, wait: wait, perByte: poolHeapPerByte(r), free: free, lazy: true, asked: time.Now()}, next, w, r)
	})
}
