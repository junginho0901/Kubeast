package registercode

import (
	"context"
	"sync"
	"time"
)

// Memory is a Store that keeps the rows in the process, for the tests of the handlers and of the routes, which have no
// database to run the table's statements on. It follows PG's conditions statement by statement.
type Memory struct {
	mu     sync.Mutex
	rows   map[string]Row
	hashes map[string]string
}

// NewMemory is an empty Memory.
func NewMemory() *Memory {
	return &Memory{rows: map[string]Row{}, hashes: map[string]string{}}
}

func (m *Memory) Create(_ context.Context, row Row, hash []byte) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	row.State = StateWaiting
	m.rows[row.ID] = row
	m.hashes[string(hash)] = row.ID
	return nil
}

func (m *Memory) Delete(_ context.Context, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.rows, id)
	for h, rid := range m.hashes {
		if rid == id {
			delete(m.hashes, h)
		}
	}
	return nil
}

func (m *Memory) ByHash(_ context.Context, hash []byte) (Row, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if id, ok := m.hashes[string(hash)]; ok {
		return m.rows[id], nil
	}
	return Row{}, ErrNotFound
}

func (m *Memory) ByID(_ context.Context, id string) (Row, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if r, ok := m.rows[id]; ok {
		return r, nil
	}
	return Row{}, ErrNotFound
}

// Rows is a copy of every row, for a test to look at what is kept.
func (m *Memory) Rows() []Row {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Row, 0, len(m.rows))
	for _, r := range m.rows {
		out = append(out, r)
	}
	return out
}

// Hashes is every hash kept, for a test that holds that only hashes are.
func (m *Memory) Hashes() []string {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]string, 0, len(m.hashes))
	for h := range m.hashes {
		out = append(out, h)
	}
	return out
}

func (m *Memory) CountActive(_ context.Context, createdByID string, now time.Time) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	for _, r := range m.rows {
		if r.CreatedByID == createdByID && r.ExpiresAt.After(now) && r.State != StateRegistered {
			n++
		}
	}
	return n, nil
}

// move changes row id when it is in one of from (and not expired, when now is set).
func (m *Memory) move(id string, from []string, now *time.Time, change func(*Row)) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.rows[id]
	if !ok {
		return false
	}
	in := false
	for _, s := range from {
		in = in || r.State == s
	}
	if !in || (now != nil && !r.ExpiresAt.After(*now)) {
		return false
	}
	change(&r)
	m.rows[id] = r
	return true
}

func (m *Memory) Receive(_ context.Context, id, secretName, serverHost string, now time.Time) (bool, error) {
	m.mu.Lock()
	r, ok := m.rows[id]
	m.mu.Unlock()
	if !ok || r.Receives >= MaxReceives {
		return false, nil
	}
	return m.move(id, []string{StateWaiting, StateFailed}, &now, func(r *Row) {
		r.State, r.SecretName, r.ServerHost, r.Failure = StateReceived, secretName, serverHost, ""
		r.Receives++
	}), nil
}

func (m *Memory) Unreceive(_ context.Context, id, secretName string) (bool, error) {
	m.mu.Lock()
	r, ok := m.rows[id]
	m.mu.Unlock()
	if !ok || r.SecretName != secretName {
		return false, nil
	}
	return m.move(id, []string{StateReceived}, nil, func(r *Row) {
		r.State, r.SecretName, r.ServerHost = StateWaiting, "", ""
		if r.Receives > 0 {
			r.Receives--
		}
	}), nil
}

func (m *Memory) Claim(_ context.Context, id string, now time.Time) (bool, error) {
	return m.move(id, []string{StateReceived}, &now, func(r *Row) { r.State = StateRegistering }), nil
}

func (m *Memory) Unclaim(_ context.Context, id string) error {
	m.move(id, []string{StateRegistering}, nil, func(r *Row) { r.State = StateReceived })
	return nil
}

func (m *Memory) Registered(_ context.Context, id, clusterID, readProxyYAML string, secretGone bool) error {
	m.move(id, []string{StateRegistering}, nil, func(r *Row) {
		r.State, r.ClusterID, r.ReadProxyYAML, r.Failure = StateRegistered, clusterID, readProxyYAML, ""
		if secretGone {
			r.SecretName = ""
		}
	})
	return nil
}

func (m *Memory) Failed(_ context.Context, id, reason string, secretGone bool) error {
	m.move(id, []string{StateRegistering}, nil, func(r *Row) {
		r.State, r.Failure = StateFailed, reason
		if secretGone {
			r.SecretName = ""
		}
	})
	return nil
}

func (m *Memory) Sweep(ctx context.Context, now time.Time, deleteSecret func(ctx context.Context, name string) error) (int, int64, error) {
	m.mu.Lock()
	var expired []Row
	for _, r := range m.rows {
		if !r.ExpiresAt.After(now) && r.SecretName != "" {
			expired = append(expired, r)
		}
	}
	m.mu.Unlock()
	secrets := 0
	for _, r := range expired {
		if deleteSecret != nil {
			if err := deleteSecret(ctx, r.SecretName); err != nil {
				continue
			}
		}
		m.mu.Lock()
		x := m.rows[r.ID]
		x.SecretName = ""
		m.rows[r.ID] = x
		m.mu.Unlock()
		secrets++
	}
	var rows int64
	m.mu.Lock()
	for id, r := range m.rows {
		if r.ExpiresAt.Before(now.Add(-Keep)) && r.SecretName == "" {
			delete(m.rows, id)
			rows++
		}
	}
	m.mu.Unlock()
	return secrets, rows, nil
}
