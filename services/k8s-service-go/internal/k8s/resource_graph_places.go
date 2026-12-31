package k8s

import (
	"context"

	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// graphReadShare gives out the places of the graphs whose pods take more than one page: two are read and built at once.
// Each holds its pods, every other kind it lists and its answer, and people who open a large graph together held all of
// theirs side by side. A graph of one page of pods takes none. A holder waits for nothing but bigReadSlots, whose holders
// wait for nothing, so the two cannot hold each other up.
var graphReadShare = newClusterShare("graph read", limits.NewSlots("graph read", 2))

// graphPlace is one graph's place; its reader defers done.
type graphPlace struct{ release func() }

// take waits until ctx ends; a graph takes one place, however many of its namespaces are large.
func (p *graphPlace) take(ctx context.Context) error {
	if p.release != nil {
		return nil
	}
	release, err := graphReadShare.take(ctx, clusterOf(ctx))
	if err != nil {
		return err
	}
	p.release = release
	return nil
}

func (p *graphPlace) done() {
	if p.release != nil {
		p.release()
		p.release = nil
	}
}
