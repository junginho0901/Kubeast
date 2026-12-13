package k8s

import (
	"context"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

func tmplWith(image, envValue, arg string) map[string]interface{} {
	return map[string]interface{}{
		"metadata": map[string]interface{}{
			"labels": map[string]interface{}{"app": "web"},
			"annotations": map[string]interface{}{
				"kubectl.kubernetes.io/last-applied-configuration": `{"env":[{"name":"DB_PASSWORD","value":"` + envValue + `"}]}`,
			},
		},
		"spec": map[string]interface{}{
			"containers": []interface{}{
				map[string]interface{}{
					"name":  "app",
					"image": image,
					"args":  []interface{}{"serve", arg},
					"env": []interface{}{
						map[string]interface{}{"name": "DB_PASSWORD", "value": envValue},
						map[string]interface{}{"name": "MODE", "value": "prod"},
						map[string]interface{}{"name": "TOKEN", "valueFrom": map[string]interface{}{
							"secretKeyRef": map[string]interface{}{"name": "creds", "key": "token"}}},
					},
				},
			},
		},
	}
}

func TestRevisionDiffShowsTheImageChange(t *testing.T) {
	d := compareRevisions(
		revisionTemplate{revision: 1, template: tmplWith("web:1", "same-value-1", "--port=80")},
		revisionTemplate{revision: 2, template: tmplWith("web:2", "same-value-1", "--port=80")})
	if d.Identical || !strings.Contains(d.Diff, "-  - image: web:1") && !strings.Contains(d.Diff, "-    image: web:1") {
		t.Fatalf("image change missing:\n%s", d.Diff)
	}
	if !strings.Contains(d.Diff, "+") || d.From != 1 || d.To != 2 {
		t.Fatalf("bad answer: %+v", d)
	}
}

func TestRevisionDiffNeverCarriesAValue(t *testing.T) {
	oldSecret, newSecret := "hunter2-old-supersecret", "hunter2-new-supersecret"
	d := compareRevisions(
		revisionTemplate{revision: 1, template: tmplWith("web:1", oldSecret, "--password=abc123xyzOLD")},
		revisionTemplate{revision: 2, template: tmplWith("web:1", newSecret, "--password=abc123xyzNEW")})
	for _, bad := range []string{oldSecret, newSecret, "abc123xyzOLD", "abc123xyzNEW", "last-applied-configuration"} {
		if strings.Contains(d.Diff, bad) {
			t.Fatalf("diff holds %q:\n%s", bad, d.Diff)
		}
	}
	if !strings.Contains(d.Diff, RevisionMaskedChanged) {
		t.Fatalf("a changed value is not shown as changed:\n%s", d.Diff)
	}
	if !strings.Contains(d.Diff, "value: "+RevisionMaskedChanged) || strings.Contains(d.Diff, "value: <redacted") {
		t.Fatalf("the changed value should carry the changed mark alone:\n%s", d.Diff)
	}
}

func TestRevisionDiffOfTheSameValueIsIdentical(t *testing.T) {
	d := compareRevisions(
		revisionTemplate{revision: 1, template: tmplWith("web:1", "v-one-xxxxxxxx", "--port=80")},
		revisionTemplate{revision: 2, template: tmplWith("web:1", "v-one-xxxxxxxx", "--port=80")})
	if !d.Identical || d.Diff != "" {
		t.Fatalf("expected identical: %+v", d)
	}
}

func TestRevisionDiffOfAMaskedOnlyChangeIsNotIdentical(t *testing.T) {
	d := compareRevisions(
		revisionTemplate{revision: 1, template: tmplWith("web:1", "v-one-xxxxxxxx", "--password=abc123xyzOLD")},
		revisionTemplate{revision: 2, template: tmplWith("web:1", "v-one-xxxxxxxx", "--password=abc123xyzNEW")})
	if d.Identical || !d.MaskedOnly || d.Diff != "" {
		t.Fatalf("a change only in a masked argument must not read as identical: %+v", d)
	}
}

func TestRevisionDiffMarksAChangedValueOfASecretLookingName(t *testing.T) {
	d := compareRevisions(
		revisionTemplate{revision: 1, template: tmplWith("web:1", "value-aaaaaaaa", "--port=80")},
		revisionTemplate{revision: 2, template: tmplWith("web:1", "value-bbbbbbbb", "--port=80")})
	if d.Identical || !strings.Contains(d.Diff, "+      value: "+RevisionMaskedChanged) && !strings.Contains(d.Diff, RevisionMaskedChanged) {
		t.Fatalf("the change of DB_PASSWORD is not shown:\n%s", d.Diff)
	}
}

func TestRevisionDiffNeverCarriesAValueOfAnExecProbeOrHook(t *testing.T) {
	withExec := func(secret string) map[string]interface{} {
		tm := tmplWith("web:1", "same-value-1", "--port=80")
		c := tm["spec"].(map[string]interface{})["containers"].([]interface{})[0].(map[string]interface{})
		cmd := func() map[string]interface{} {
			return map[string]interface{}{"exec": map[string]interface{}{"command": []interface{}{"check", "--password=" + secret}}}
		}
		c["livenessProbe"], c["readinessProbe"], c["startupProbe"] = cmd(), cmd(), cmd()
		c["lifecycle"] = map[string]interface{}{"postStart": cmd(), "preStop": cmd()}
		return tm
	}
	d := compareRevisions(
		revisionTemplate{revision: 1, template: withExec("probeSecretOLD123")},
		revisionTemplate{revision: 2, template: withExec("probeSecretNEW456")})
	for _, bad := range []string{"probeSecretOLD123", "probeSecretNEW456"} {
		if strings.Contains(d.Diff, bad) {
			t.Fatalf("diff holds %q:\n%s", bad, d.Diff)
		}
	}
	if d.Identical || !d.MaskedOnly {
		t.Fatalf("a change only in masked exec words reads as masked-only: %+v", d)
	}
}

func TestRevisionDiffDoesNotChangeTheTemplates(t *testing.T) {
	a := tmplWith("web:1", "keepme-value-1", "--port=80")
	compareRevisions(revisionTemplate{revision: 1, template: a}, revisionTemplate{revision: 2, template: tmplWith("web:2", "x-value-two", "--port=80")})
	env := a["spec"].(map[string]interface{})["containers"].([]interface{})[0].(map[string]interface{})["env"].([]interface{})[0].(map[string]interface{})
	if env["value"] != "keepme-value-1" {
		t.Fatalf("the caller's template was masked in place: %v", env["value"])
	}
}

func TestPickRevisions(t *testing.T) {
	all := []revisionTemplate{{revision: 3}, {revision: 1}, {revision: 2}}
	a, b, err := pickRevisions(all, 0, 0)
	if err != nil || a.revision != 2 || b.revision != 3 {
		t.Fatalf("default pair: %v %v %v", a.revision, b.revision, err)
	}
	a, b, err = pickRevisions(all, 1, 3)
	if err != nil || a.revision != 1 || b.revision != 3 {
		t.Fatalf("named pair: %v", err)
	}
	if _, _, err = pickRevisions(all, 0, 1); !apierrors.IsNotFound(err) {
		t.Fatalf("no earlier revision should be not found: %v", err)
	}
	if _, _, err = pickRevisions(all, 9, 3); !apierrors.IsNotFound(err) || !strings.Contains(err.Error(), "kept: 1, 2, 3") {
		t.Fatalf("dropped revision should name the kept ones: %v", err)
	}
	if _, _, err = pickRevisions(nil, 0, 0); !apierrors.IsNotFound(err) {
		t.Fatalf("none kept: %v", err)
	}
}

func TestRevisionDiffIsCut(t *testing.T) {
	big := tmplWith("web:1", "v-big-xxxxxxxx", "--port=80")
	spec := big["spec"].(map[string]interface{})
	var lines []interface{}
	// long lines, few of them: the diff passes RevisionDiffMax without a line count that makes Myers hold gigabytes
	for i := 0; i < 1500; i++ {
		lines = append(lines, strings.Repeat("x", 400))
	}
	spec["initContainers"] = []interface{}{map[string]interface{}{"name": "i", "image": "i:1", "args": lines}}
	d := compareRevisions(revisionTemplate{revision: 1, template: tmplWith("web:1", "v-big-xxxxxxxx", "--port=80")}, revisionTemplate{revision: 2, template: big})
	if d.TooLarge || !d.Truncated || d.Diff == "" || len(d.Diff) > RevisionDiffMax {
		t.Fatalf("truncated=%v toolarge=%v len=%d", d.Truncated, d.TooLarge, len(d.Diff))
	}
}

func tmplWithArgWord(n int, word, image string) map[string]interface{} {
	t := tmplWith("web:1", "v-lines", "--port=80")
	var args []interface{}
	for i := 0; i < n; i++ {
		args = append(args, word)
	}
	t["spec"].(map[string]interface{})["initContainers"] = []interface{}{map[string]interface{}{"name": "i", "image": image, "args": args}}
	return t
}

func TestRevisionDiffOfABigTemplateWithOneLineChangedIsMade(t *testing.T) {
	d := compareRevisions(revisionTemplate{revision: 1, template: tmplWithArgWord(5000, "a", "i:1")}, revisionTemplate{revision: 2, template: tmplWithArgWord(5000, "a", "i:2")})
	if d.TooLarge || d.Truncated || !strings.Contains(d.Diff, "-  - image: i:1") && !strings.Contains(d.Diff, "-    image: i:1") {
		t.Fatalf("one line changed in 5000: toolarge=%v truncated=%v diff=%q", d.TooLarge, d.Truncated, d.Diff)
	}
}

func TestRevisionDiffOfCompletelyDifferentBigTemplatesIsNotMade(t *testing.T) {
	d := compareRevisions(revisionTemplate{revision: 1, template: tmplWithArgWord(2000, "a", "i:1")}, revisionTemplate{revision: 2, template: tmplWithArgWord(2000, "b", "i:1")})
	if !d.TooLarge || !d.Truncated || d.Diff != "" || d.Identical {
		t.Fatalf("too large: %+v", d)
	}
}

func TestRevisionDiffCostBoundary(t *testing.T) {
	// n lines against n other lines: (2n+1)(4n+1)·8 bytes
	same := func(n int) (string, string) { return strings.Repeat("a\n", n), strings.Repeat("b\n", n) }
	if revisionTextsTooLarge(same(886)) {
		t.Fatal("886 + 886 different lines are within 48 MiB")
	}
	if !revisionTextsTooLarge(same(887)) {
		t.Fatal("887 + 887 different lines are past 48 MiB")
	}
}

func TestRevisionDiffCostLeavesTheSharedHeadAndTail(t *testing.T) {
	head, tail := strings.Repeat("h\n", 5000), strings.Repeat("t\n", 5000)
	if got, want := revisionDiffCost(head+"a\n"+tail, head+"b\n"+tail), int64(3)*(2*20002+1)*8; got != want {
		t.Fatalf("cost %d, want %d", got, want)
	}
	if got, want := revisionDiffCost("a\n", "a\nb\n"), int64(2)*(2*3+1)*8; got != want {
		t.Fatalf("cost of an added line %d, want %d", got, want)
	}
}

func TestRevisionDiffSlotsHoldTwoAtATime(t *testing.T) {
	slots := make(chan struct{}, cap(revisionDiffSlots))
	var running, most int32
	var wg sync.WaitGroup
	started, release := make(chan struct{}, 3), make(chan struct{})
	for i := 0; i < 3; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = inRevisionDiffSlot(context.Background(), slots, func() {
				n := atomic.AddInt32(&running, 1)
				for {
					m := atomic.LoadInt32(&most)
					if n <= m || atomic.CompareAndSwapInt32(&most, m, n) {
						break
					}
				}
				started <- struct{}{}
				<-release
				atomic.AddInt32(&running, -1)
			})
		}()
	}
	<-started
	<-started
	select {
	case <-started:
		t.Fatal("a third diff started while two held the slots")
	case <-time.After(50 * time.Millisecond):
	}
	close(release)
	wg.Wait()
	if most != 2 {
		t.Fatalf("most at once: %d, want 2", most)
	}
}

func TestRevisionDiffProcessSlotsAreTwo(t *testing.T) {
	if cap(revisionDiffSlots) != 2 {
		t.Fatalf("process slots: %d, want 2", cap(revisionDiffSlots))
	}
}

func TestRevisionDiffOfAWorkloadTakesAProcessSlot(t *testing.T) {
	for i := 0; i < cap(revisionDiffSlots); i++ {
		revisionDiffSlots <- struct{}{}
	}
	t.Cleanup(func() {
		for i := 0; i < cap(revisionDiffSlots); i++ {
			<-revisionDiffSlots
		}
	})
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	d, err := compareRevisionsCtx(ctx, revisionTemplate{revision: 1, template: tmplWith("web:1", "v", "--port=80")}, revisionTemplate{revision: 2, template: tmplWith("web:2", "v", "--port=80")})
	if err == nil || d != nil {
		t.Fatalf("a diff was computed with no slot free: %v %v", d, err)
	}
}

func TestRevisionDiffWaitingForASlotEndsWithTheRequest(t *testing.T) {
	slots := make(chan struct{}, 1)
	slots <- struct{}{}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	ran := false
	if err := inRevisionDiffSlot(ctx, slots, func() { ran = true }); err == nil || ran {
		t.Fatalf("err=%v ran=%v", err, ran)
	}
}
