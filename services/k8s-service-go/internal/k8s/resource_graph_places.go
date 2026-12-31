package k8s

import (
	"context"
	"math"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// graphReadShare gives out the places of the graphs whose pods take more than one page: at most two are read and built
// at once, one while memory is short (graphPast).
// Each holds its pods, every other kind it lists and its answer, and people who open a large graph together held all of
// theirs side by side. A graph of one page of pods takes none. A holder waits for nothing but bigReadSlots, whose holders
// wait for nothing, so the two cannot hold each other up.
var graphReadShare = newClusterShare("graph read", limits.NewSlots("graph read", 2))

// graphPast lets a second graph be read and built only where there is memory for it.
var graphPast = &graphMemory{freed: make(chan struct{})}

// graphMemoryShare is the share of the collector's limit past which only one graph is read and built. Two large graphs
// took 240-300 MiB of the 653 MiB limit of the 768 MiB container, and a crowd's requests on top of them ran it out.
const graphMemoryShare = 0.45

// graphMemoryRecheck is how often a waiting graph looks at the memory again; the reading is renewed once a second.
const graphMemoryRecheck = 500 * time.Millisecond

// graphMemory counts the graphs being read and built. The first always starts; another waits while the memory held is
// past graphMemoryShare of the limit and one is still running.
type graphMemory struct {
	mu      sync.Mutex
	running int
	freed   chan struct{} // closed and replaced when a graph ends
	// held reads the memory held against the collector's limit and that limit; nil = the memory is not looked at.
	held func() (held, limit uint64)
}

// GraphMemoryFrom sets the reading of the memory, before the service answers requests.
func GraphMemoryFrom(held func() (held, limit uint64)) { graphPast.held = held }

func (m *graphMemory) full() bool {
	if m.held == nil {
		return false
	}
	held, limit := m.held()
	return limit > 0 && limit < math.MaxInt64 && float64(held) > graphMemoryShare*float64(limit)
}

// enter waits until ctx ends and returns the function that says the graph ended.
func (m *graphMemory) enter(ctx context.Context) (func(), error) {
	for {
		m.mu.Lock()
		if m.running == 0 || !m.full() {
			m.running++
			m.mu.Unlock()
			return m.leave, nil
		}
		freed := m.freed
		m.mu.Unlock()
		select {
		case <-freed:
		case <-time.After(graphMemoryRecheck):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

func (m *graphMemory) leave() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.running--
	close(m.freed)
	m.freed = make(chan struct{})
}

// graphBuild gives the graphs that hold a place their turn to build and encode, one at a time: both are read side by
// side, and building the answer is what takes the most on top of what was read. A graph that waits holds what it read.
var graphBuild = limits.NewSlots("graph build", 1)

// graphPlace is one graph's place; its reader defers done.
type graphPlace struct{ release, built func() }

// build waits until ctx ends for the turn to build; a graph without a place takes none.
func (p *graphPlace) build(ctx context.Context) error {
	if p.release == nil || p.built != nil {
		return nil
	}
	give, err := graphBuild.Take(ctx)
	if err != nil {
		return err
	}
	p.built = give
	return nil
}

// doneBuilding gives the turn to the next graph.
func (p *graphPlace) doneBuilding() {
	if p.built != nil {
		p.built()
		p.built = nil
	}
}

// take waits until ctx ends; a graph takes one place, however many of its namespaces are large.
func (p *graphPlace) take(ctx context.Context) error {
	if p.release != nil {
		return nil
	}
	give, err := graphReadShare.take(ctx, clusterOf(ctx))
	if err != nil {
		return err
	}
	leave, err := graphPast.enter(ctx)
	if err != nil {
		give()
		return err
	}
	p.release = func() {
		leave()
		give()
	}
	return nil
}

func (p *graphPlace) done() {
	p.doneBuilding()
	if p.release != nil {
		p.release()
		p.release = nil
	}
}
