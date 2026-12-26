package helm

import (
	"errors"
	"strings"

	"helm.sh/helm/v3/pkg/storage/driver"
)

// ErrNotFound is returned when a release or a revision does not exist.
// The handler layer maps it to HTTP 404.
var ErrNotFound = errors.New("release not found")

// ErrInvalidSection is returned for unknown section kinds in URLs.
// Mapped to HTTP 400 in the handler layer.
var ErrInvalidSection = errors.New("invalid section")

// ErrInvalidRevision is returned when a diff names a revision that is not
// positive. Mapped to HTTP 400 in the handler layer.
var ErrInvalidRevision = errors.New("from/to revisions must be positive")

// ErrInvalidValues is returned when an upgrade's values are not a YAML map. The
// parser's words after it can quote the values, so the audit row keeps this part only.
var ErrInvalidValues = errors.New("values must be valid YAML")

// ErrSubcharts is a change of values refused because the release has subcharts (subcharts.go). Mapped to HTTP 400.
var ErrSubcharts = errors.New("the values of a release with subcharts cannot be changed here")

// translateSDKError converts a low-level Helm SDK error to one of our
// sentinel errors where possible, preserving the original message.
// Used so callers can errors.Is(err, helm.ErrNotFound) without importing
// the Helm driver package.
func translateSDKError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, driver.ErrReleaseNotFound) {
		return ErrNotFound
	}
	// Helm's words for a release its storage does not have, where the chain was lost. Any other "not found" (an object,
	// a namespace, a kind) is why an action failed and keeps its words.
	if strings.HasSuffix(err.Error(), "release: not found") {
		return ErrNotFound
	}
	return err
}

// ErrActionFailed is an upgrade, rollback or uninstall that found its release and then failed. Whatever its words say was not
// found, the release was, so the handler does not answer 404.
var ErrActionFailed = errors.New("the helm action failed")

type actionError struct{ err error }

func (e *actionError) Error() string        { return e.err.Error() }
func (e *actionError) Unwrap() error        { return e.err }
func (e *actionError) Is(target error) bool { return target == ErrActionFailed }

// actionFailed marks err, an action's on a release that was read, unless the release has gone since.
func actionFailed(err error) error {
	if err == nil || errors.Is(err, ErrNotFound) {
		return err
	}
	return &actionError{err}
}
