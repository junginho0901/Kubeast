package k8s

import (
	"strings"
	"testing"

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
	if !d.Truncated || len(d.Diff) > RevisionDiffMax {
		t.Fatalf("truncated=%v len=%d", d.Truncated, len(d.Diff))
	}
}

func tmplWithArgLines(n int) map[string]interface{} {
	t := tmplWith("web:1", "v-lines", "--port=80")
	var args []interface{}
	for i := 0; i < n; i++ {
		args = append(args, "a")
	}
	t["spec"].(map[string]interface{})["initContainers"] = []interface{}{map[string]interface{}{"name": "i", "image": "i:1", "args": args}}
	return t
}

func TestRevisionDiffTooLargeIsNotMade(t *testing.T) {
	d := compareRevisions(revisionTemplate{revision: 1, template: tmplWithArgLines(1)}, revisionTemplate{revision: 2, template: tmplWithArgLines(RevisionDiffMaxLines)})
	if !d.TooLarge || !d.Truncated || d.Diff != "" || d.Identical {
		t.Fatalf("too large: %+v", d)
	}
}

func TestRevisionDiffJustUnderTheLimitIsMade(t *testing.T) {
	// each template's YAML holds the args lines plus a fixed number of other lines
	n := RevisionDiffMaxLines / 2
	for revisionTextsTooLarge(maskedTemplateYAML(tmplWithArgLines(n), nil, false), maskedTemplateYAML(tmplWithArgLines(n+1), nil, true)) {
		n--
	}
	d := compareRevisions(revisionTemplate{revision: 1, template: tmplWithArgLines(n)}, revisionTemplate{revision: 2, template: tmplWithArgLines(n + 1)})
	if d.TooLarge || d.Truncated || !strings.Contains(d.Diff, "+") {
		t.Fatalf("under the limit: toolarge=%v truncated=%v len=%d", d.TooLarge, d.Truncated, len(d.Diff))
	}
}

func TestRevisionTextsTooLarge(t *testing.T) {
	half := strings.Repeat("x\n", RevisionDiffMaxLines/2)
	if revisionTextsTooLarge(half, half) {
		t.Fatal("exactly the limit is made")
	}
	if !revisionTextsTooLarge(half, half+"x\n") {
		t.Fatal("one line over is not made")
	}
}
