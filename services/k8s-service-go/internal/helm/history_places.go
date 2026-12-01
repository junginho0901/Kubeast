package helm

import (
	"context"
	"errors"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// Helm's SDK decodes every revision of a release and holds them all for an upgrade and its preview (Storage.Last),
// a rollback (Last, History), an uninstall (History) and, as it writes a revision past maxHistory, for the deletes
// (removeLeastRecent): a release of 157 revisions of about 1 MiB held 110 to 175 MiB for one such action. These take
// one of wholeHistoryReads places first, so a few at once cannot take k8s-service past its memory limit whatever the
// releases keep; the reads go a revision or a page at a time (storage_read.go, history.go). A test run (Last too) takes
// none: it holds its action while the test pods run.
const wholeHistoryReads = 2

var (
	wholeHistoryPlaces = limits.NewSlots("helm whole-history action", wholeHistoryReads)
	// wholeHistoryWait is how long an action waits for a place before it is answered ErrBusy.
	wholeHistoryWait = 10 * time.Second
)

// ErrBusy is an action that waited wholeHistoryWait for one of the places the others held. Mapped to HTTP 503.
var ErrBusy = errors.New("helm busy: other Helm actions of this server read every revision of their releases; try again in a moment")

// wholeHistory runs an action of the SDK that holds every revision of a release, holding one of the places.
func wholeHistory(ctx context.Context, run func() error) error {
	give, err := takeWholeHistory(ctx)
	if err != nil {
		return err
	}
	defer give()
	return run()
}

// takeWholeHistory waits for a place; ErrBusy past wholeHistoryWait, ctx's error once ctx ends.
func takeWholeHistory(ctx context.Context) (func(), error) {
	wait, cancel := context.WithTimeout(ctx, wholeHistoryWait)
	defer cancel()
	give, err := wholeHistoryPlaces.Take(wait)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, ErrBusy
	}
	return give, nil
}
