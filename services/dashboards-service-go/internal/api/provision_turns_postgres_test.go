package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// ofValues is a dashboard document that holds about n values.
func ofValues(name string, n int) []byte {
	b, _ := json.Marshal(doc(name))
	return []byte(strings.Replace(string(b), `"spec":{`, `"spec":{"ext":{"a":[`+strings.Repeat("1,", n)+`1]},`, 1))
}

func allTurnsFree(t *testing.T, when string) {
	t.Helper()
	if !valueTurns.TryAcquire(maxValuesAtOnce) {
		t.Fatalf("%s: a turn was not given back", when)
	}
	valueTurns.Release(maxValuesAtOnce)
}

func setTurnTimes(t *testing.T, wait, hold time.Duration) {
	w, h := fileWait, fileHold
	fileWait, fileHold = wait, hold
	t.Cleanup(func() { fileWait, fileHold = w, h })
}

func TestPostgres_AScanStandsInTheLineOfTheRequestsValues(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	p.write("web", ofValues("web", 10))
	if !valueTurns.TryAcquire(maxValuesAtOnce) {
		t.Fatal("turns are taken")
	}
	done := make(chan bool)
	go func() { done <- p.runner.Scan(context.Background()) }()
	select {
	case <-done:
		t.Fatal("the scan did not wait")
	case <-time.After(500 * time.Millisecond):
	}
	valueTurns.Release(maxValuesAtOnce)
	if !<-done || p.runner.Status().Sources[0].Created != 1 {
		t.Fatalf("%+v", p.runner.Status())
	}
	allTurnsFree(t, "after the scan")

	// the wait has an end: the source is read again later
	setTurnTimes(t, 100*time.Millisecond, time.Second)
	p.write("web", ofValues("web", 11))
	if !valueTurns.TryAcquire(maxValuesAtOnce) {
		t.Fatal("turns are taken")
	}
	ended := p.runner.Scan(context.Background())
	valueTurns.Release(maxValuesAtOnce)
	s := p.runner.Status().Sources[0]
	if ended || s.Complete || s.Updated != 0 || failureOf(s, "web") != "not written, tried again" {
		t.Fatalf("%v %+v", ended, s)
	}
	allTurnsFree(t, "after a wait that ran out")

	// a scan that is cancelled while it waits takes nothing
	setTurnTimes(t, time.Minute, time.Second)
	if !valueTurns.TryAcquire(maxValuesAtOnce) {
		t.Fatal("turns are taken")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancel()
	ended = p.runner.Scan(ctx)
	valueTurns.Release(maxValuesAtOnce)
	if ended {
		t.Fatal("a cancelled scan ended")
	}
	allTurnsFree(t, "after a cancel")
}

func TestPostgres_AScanGivesItsTurnBackHoweverAFileEnds(t *testing.T) {
	w := newFilesWorld(t)
	execSQL(t, w.pool, `CREATE FUNCTION refuse_one() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.slug = 'refused' THEN RAISE EXCEPTION 'no' USING ERRCODE = '22003'; END IF;
			IF NEW.slug = 'broken' THEN RAISE EXCEPTION 'no' USING ERRCODE = '57014'; END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER refuse_one BEFORE INSERT ON dash_dashboards FOR EACH ROW EXECUTE FUNCTION refuse_one()`)
	p := w.pod(store.Shared)
	p.write("a-good", ofValues("good", 10))
	p.write("b-number", []byte(`{"spec":{"ext":1e999999}}`))
	p.write("c-field", []byte(`{"nothing":1}`))
	p.write("d-twice", ofValues("good", 11))
	p.write("e-cluster", []byte(strings.Replace(string(ofValues("elsewhere", 10)), `"c1"`, `"c9"`, 1)))
	p.write("f-refused", ofValues("refused", 10))
	p.write("g-large", ofValues("large", maxBodyValues))
	s := p.scan()
	if s.Created != 1 || s.Failed != 6 || s.Complete {
		t.Fatalf("%+v", s)
	}
	allTurnsFree(t, "after files that fail")
	p.write("h-broken", ofValues("broken", 10))
	if p.runner.Scan(context.Background()) {
		t.Fatal("the scan ended")
	}
	allTurnsFree(t, "after a database error")
}

// A database that hangs under a scan holds the turn no longer than a request waits.
func TestPostgres_AHungWriteOfAScanTurnsNoPersonAway(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	p.write("web", ofValues("web", 60_000))
	lock, err := w.pool.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = lock.Rollback(context.Background()) }()
	if _, err := lock.Exec(t.Context(), `LOCK TABLE dash_dashboards IN EXCLUSIVE MODE`); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name   string
		hold   time.Duration
		cancel bool
	}{{"held long enough", time.Second, false}, {"cancelled", time.Minute, true}} {
		setTurnTimes(t, time.Minute, c.hold)
		ctx, cancel := context.WithCancel(t.Context())
		done := make(chan bool)
		go func() { done <- p.runner.Scan(ctx) }()
		for until := time.Now().Add(10 * time.Second); valueTurns.TryAcquire(maxValuesAtOnce); time.Sleep(time.Millisecond) {
			valueTurns.Release(maxValuesAtOnce)
			if time.Now().After(until) {
				t.Fatalf("%s: the scan took no turn: %+v", c.name, p.runner.Status())
			}
		}
		if c.cancel {
			cancel()
		} else if rec := p.do(writer, http.MethodPost, "/validate", string(ofValues("mine", 90_000))); rec.Code != http.StatusOK {
			t.Fatalf("a request beside a hung scan = %d %s", rec.Code, rec.Body.String())
		}
		select {
		case ended := <-done:
			if ended {
				t.Fatalf("%s: the scan ended", c.name)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("%s: the scan hangs", c.name)
		}
		cancel()
		allTurnsFree(t, c.name)
	}
	if err := lock.Rollback(t.Context()); err != nil {
		t.Fatal(err)
	}
	setTurnTimes(t, time.Minute, time.Minute)
	if s := p.scan(); s.Created != 1 {
		t.Fatalf("%+v", s)
	}
}

// slowWrites makes the insert of every dashboard whose name begins with slow take longer than the tests give a file.
func slowWrites(t *testing.T, w *filesWorld) {
	execSQL(t, w.pool, `CREATE OR REPLACE FUNCTION slow_one() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN
			IF NEW.slug LIKE 'slow%' THEN PERFORM pg_sleep(30); END IF;
			RETURN NEW;
		END $$;
		CREATE TRIGGER slow_one BEFORE INSERT ON dash_dashboards FOR EACH ROW EXECUTE FUNCTION slow_one()`)
}

// A file that does not get its database time fails alone, is read again, and only so often.
func TestPostgres_ALateFileStopsNoOther(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	p.write("z-stale", doc("stale"))
	p.scan()
	p.remove("z-stale")
	slowWrites(t, w)
	setTurnTimes(t, time.Minute, 5*time.Second)
	p.write("a-first", doc("first"))
	p.write("b-slow", doc("slow"))
	p.write("c-last", doc("last"))
	for scan := 1; scan <= 4; scan++ {
		// the first three scans are read again, after that the file waits for a change, the timer or a reload
		if ended := p.runner.Scan(context.Background()); ended != (scan == 4) {
			t.Fatalf("scan %d ended = %v", scan, ended)
		}
		s := p.runner.Status().Sources[0]
		want := "not done in time, tried again"
		if scan == 4 {
			want = "not done in time, waits for the next change, timer or reload"
		}
		if s.Complete || s.Failed != 1 || s.Missing != 0 || s.Created+s.Unchanged != 2 || failureOf(s, "b-slow") != want {
			t.Fatalf("scan %d: %+v", scan, s)
		}
		if w.rowOf("stale").missing {
			t.Fatal("missing was marked")
		}
		allTurnsFree(t, "after a late file")
	}
	execSQL(t, w.pool, `DROP TRIGGER slow_one ON dash_dashboards`)
	if s := p.scan(); s.Created != 1 || !s.Complete || !w.rowOf("stale").missing {
		t.Fatalf("%+v", s)
	}
	// a scan without a late file starts the count again
	slowWrites(t, w)
	p.write("d-slower", doc("slower"))
	if p.runner.Scan(context.Background()) {
		t.Fatal("not read again")
	}
}

func TestPostgres_ASourceStopsWhenTheDatabaseIsSlow(t *testing.T) {
	w := newFilesWorld(t)
	slowWrites(t, w)
	// long enough for a write on a new connection, which the one before it cost, on a busy machine
	setTurnTimes(t, time.Minute, 4*time.Second)
	// a database that does not answer the question asked after three late files
	silent := func(ctx context.Context) error {
		<-ctx.Done()
		return ctx.Err()
	}

	p := w.pod(store.Shared)
	p.runner.Ping = silent
	for i := range 8 {
		p.write(fmt.Sprintf("f%d", i), doc(fmt.Sprintf("slow%d", i)))
	}
	for scan := 1; scan <= 2; scan++ {
		if p.runner.Scan(context.Background()) {
			t.Fatal("the scan ended")
		}
		if s := p.runner.Status().Sources[0]; s.Failed != 3 || s.Complete {
			t.Fatalf("scan %d, all slow: %+v", scan, s)
		}
	}

	// every other file slow: stopped at the third late one
	p = w.pod(store.Shared)
	p.runner.Ping = silent
	for i := range 24 {
		name := fmt.Sprintf("fast%d", i)
		if i%2 == 0 {
			name = fmt.Sprintf("slow%d", i)
		}
		p.write(fmt.Sprintf("f%02d", i), doc(name))
	}
	if p.runner.Scan(context.Background()) {
		t.Fatal("the scan ended")
	}
	if s := p.runner.Status().Sources[0]; s.Failed != 3 || s.Created != 2 {
		t.Fatalf("every other slow: %+v", s)
	}
	allTurnsFree(t, "after a stopped source")

	// a turn that never comes stops it at the first file
	setTurnTimes(t, 50*time.Millisecond, time.Second)
	if !valueTurns.TryAcquire(maxValuesAtOnce) {
		t.Fatal("turns are taken")
	}
	ended := p.runner.Scan(context.Background())
	valueTurns.Release(maxValuesAtOnce)
	if s := p.runner.Status().Sources[0]; ended || s.Failed != 1 {
		t.Fatalf("no turn: %v %+v", ended, s)
	}
	allTurnsFree(t, "after a wait that ran out")
}

// A database that answers keeps a scan going past files that are always late.
func TestPostgres_SlowFilesKeepNoneBehindThem(t *testing.T) {
	w := newFilesWorld(t)
	slowWrites(t, w)
	setTurnTimes(t, time.Minute, 5*time.Second)
	p := w.pod(store.Shared)
	for i := range 3 {
		p.write(fmt.Sprintf("a%d", i), doc(fmt.Sprintf("slow%d", i)))
	}
	p.write("z-good", doc("good"))
	for scan, want := range []struct{ created, unchanged int }{{1, 0}, {0, 1}} {
		if p.runner.Scan(context.Background()) {
			t.Fatalf("scan %d ended", scan+1)
		}
		if s := p.runner.Status().Sources[0]; s.Failed != 3 || s.Created != want.created || s.Unchanged != want.unchanged {
			t.Fatalf("scan %d: %+v", scan+1, s)
		}
		allTurnsFree(t, "after late files")
	}
}

// Of two files of one folder and name the first is the dashboard, also while it is late.
func TestPostgres_ALateFileKeepsItsNameFromTheNextOne(t *testing.T) {
	w := newFilesWorld(t)
	slowWrites(t, w)
	setTurnTimes(t, time.Minute, 2*time.Second)
	p := w.pod(store.Shared)
	p.write("a-first", doc("slow"))
	p.write("b-second", doc("slow"))
	for scan := 1; scan <= 2; scan++ {
		p.runner.Scan(context.Background())
		s := p.runner.Status().Sources[0]
		if s.Failed != 2 || s.Created != 0 || failureOf(s, "a-first") != "not done in time, tried again" ||
			failureOf(s, "b-second") != "the file cm/a-first.dashboard.json has the same folder and name" {
			t.Fatalf("scan %d: %+v", scan, s)
		}
	}
}

// A file that gets no turn has not said its name yet, so no file after it is applied.
func TestPostgres_AFileWithNoTurnKeepsItsNameFromTheNextOne(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	p.write("a-first", titled("web", "First"))
	p.write("b-second", titled("web", "Second"))
	setTurnTimes(t, 50*time.Millisecond, time.Second)
	if !valueTurns.TryAcquire(maxValuesAtOnce) {
		t.Fatal("turns are taken")
	}
	ended := p.runner.Scan(context.Background())
	valueTurns.Release(maxValuesAtOnce)
	if s := p.runner.Status().Sources[0]; ended || s.Failed != 1 || s.Created != 0 || failureOf(s, "a-first") != "not written, tried again" {
		t.Fatalf("%v %+v", ended, s)
	}
	if n := w.count(`SELECT count(*) FROM dash_dashboards`); n != 0 {
		t.Fatalf("%d dashboards", n)
	}
	setTurnTimes(t, time.Minute, time.Minute)
	if s := p.scan(); s.Created != 1 || s.Failed != 1 || w.rowOf("web").title != "First" {
		t.Fatalf("%+v", s)
	}
}

// A file's time ends its queries, not its commit: the row and its audit row are written together.
func TestPostgres_ACommitIsNotCutByTheFilesTime(t *testing.T) {
	w := newFilesWorld(t)
	execSQL(t, w.pool, `CREATE FUNCTION slow_commit() RETURNS trigger LANGUAGE plpgsql AS $$
		BEGIN PERFORM pg_sleep(3); RETURN NULL; END $$;
		CREATE CONSTRAINT TRIGGER slow_commit AFTER INSERT ON dash_dashboards DEFERRABLE INITIALLY DEFERRED
			FOR EACH ROW EXECUTE FUNCTION slow_commit()`)
	setTurnTimes(t, time.Minute, 2*time.Second)
	p := w.pod(store.Shared)
	p.write("web", doc("web"))
	if s := p.scan(); s.Created != 1 || s.Failed != 0 {
		t.Fatalf("%+v", s)
	}
	if r := one(t, p.rows.take()); r.Action != ActionProvision {
		t.Fatalf("%+v", r)
	}
}

// Neither people nor the scan is kept from its turn by the other, however long both go on.
func TestPostgres_PeopleAndAScanBothGetTheirTurns(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	for i := range 8 {
		p.write(fmt.Sprintf("f%d", i), ofValues(fmt.Sprintf("f%d", i), 60_000))
	}
	body := string(ofValues("mine", 90_000))
	stop := make(chan struct{})
	var wg sync.WaitGroup
	var mu sync.Mutex
	codes := map[int]int{}
	for range 6 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				code := p.do(writer, http.MethodPost, "/validate", body).Code
				mu.Lock()
				codes[code]++
				mu.Unlock()
			}
		}()
	}
	scanned := make(chan bool)
	go func() { scanned <- p.runner.Scan(context.Background()) && p.runner.Scan(context.Background()) }()
	var ended bool
	select {
	case ended = <-scanned:
	case <-time.After(2 * time.Minute):
		t.Error("the scan did not get through")
	}
	close(stop)
	wg.Wait()
	s := p.runner.Status().Sources[0]
	if !ended || s.Unchanged != 8 || len(codes) != 1 || codes[http.StatusOK] < 6 {
		t.Fatalf("%v %+v, answers %v", ended, s, codes)
	}
	allTurnsFree(t, "at the end")
}

// The reload's audit row counts every failed file, not only the ones the status names.
func TestPostgres_AReloadRecordsEveryFailedFile(t *testing.T) {
	w := newFilesWorld(t)
	p := w.pod(store.Shared)
	for i := range 55 {
		p.write(fmt.Sprintf("bad%d", i), []byte(`{"nothing":1}`))
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); p.runner.Run(ctx) }()
	defer func() { cancel(); <-done }()
	if rec := p.do(admin, http.MethodPost, "/provisioning/reload", nil); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"complete":false`) {
		t.Fatalf("reload = %d %.300s", rec.Code, rec.Body.String())
	}
	for _, r := range p.rows.take() {
		if r.ActorUserID == admin.UserID {
			if !strings.Contains(string(r.After), `"failed":55`) {
				t.Fatalf("%s", r.After)
			}
			return
		}
	}
	t.Fatal("no row of the reload")
}
