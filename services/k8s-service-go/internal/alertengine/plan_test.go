package alertengine

import (
	"slices"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
)

var planStart = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func firingAlert(fingerprint, clusterID string) alert {
	return alert{Fingerprint: fingerprint, ClusterID: clusterID, Kind: alertrules.KindMetric, Firing: true, StartsAt: planStart,
		Labels: map[string]string{"alertname": "down", "cluster": "Prod"}}
}

func planOf(at time.Duration, alerts []alert, silences []alertrules.Silence, log []sentGroup) []groupSend {
	return plan(planInput{Now: planStart.Add(at), Tree: alertrules.Route{ContactPoint: "cp"}.Prepared(),
		Contacts: map[string]alertrules.ContactPoint{"cp": {ID: "cp", AllClusters: true}}, Alerts: alerts, Silences: silences, Log: log})
}

func silenceOf(clusterID string) alertrules.Silence {
	return alertrules.Silence{ClusterID: clusterID, StartsAt: planStart.Add(-time.Hour), EndsAt: planStart.Add(time.Hour),
		Matchers: []alertrules.SilenceMatcher{{Name: "alertname", Value: "down", IsEqual: true}}}
}

// Two clusters may give one display name, so their alerts carry the same labels: the silence of one says nothing about
// the other. Without the comparison of cluster ids this sends nothing.
func TestASilenceMutesItsOwnClusterAlone(t *testing.T) {
	alerts := []alert{firingAlert("a", "one")}
	if got := planOf(time.Minute, alerts, []alertrules.Silence{silenceOf("two")}, nil); len(got) != 1 || !got[0].Send || len(got[0].Active) != 1 {
		t.Fatalf("another cluster's silence muted the alert: %+v", got)
	}
	if got := planOf(time.Minute, alerts, []alertrules.Silence{silenceOf("one")}, nil); len(got) != 0 {
		t.Fatalf("the cluster's own silence did not mute: %+v", got)
	}
}

func TestAGroupWaitsThenKeepsItsIntervalAndRepeats(t *testing.T) {
	one := []alert{firingAlert("a", "c")}
	if got := planOf(29*time.Second, one, nil, nil); len(got) != 0 {
		t.Fatalf("sent before group_wait: %+v", got)
	}
	first := planOf(30*time.Second, one, nil, nil)
	if len(first) != 1 || !first[0].Send || !slices.Equal(first[0].Firing, []string{"a"}) {
		t.Fatalf("after group_wait: %+v", first)
	}
	log := []sentGroup{{Contact: "cp", Key: first[0].Key, Firing: first[0].Firing, SentAt: first[0].SentAt}}

	two := append(slices.Clone(one), firingAlert("b", "c"))
	if got := planOf(5*time.Minute, two, nil, log); len(got) != 0 {
		t.Fatalf("a change before group_interval: %+v", got)
	}
	if got := planOf(5*time.Minute+30*time.Second, two, nil, log); len(got) != 1 || len(got[0].Active) != 2 {
		t.Fatalf("a change after group_interval: %+v", got)
	}
	if got := planOf(4*time.Hour, one, nil, log); len(got) != 0 {
		t.Fatalf("repeated early: %+v", got)
	}
	if got := planOf(4*time.Hour+30*time.Second, one, nil, log); len(got) != 1 || !got[0].Send {
		t.Fatalf("not repeated: %+v", got)
	}
}

// An alert whose group key changes still fires: it goes on in the new group and is not resolved in the old one, whose
// incident a pager closes.
func TestAMovedAlertIsNotResolved(t *testing.T) {
	alerts := []alert{firingAlert("a", "c")}
	log := []sentGroup{{Contact: "cp", Key: "before", Firing: []string{"a"}, SentAt: planStart}}
	for kind, closed := range map[string]bool{"slack": false, "pagerduty": true} {
		of := func(log []sentGroup) []groupSend {
			return plan(planInput{Now: planStart.Add(time.Minute), Tree: alertrules.Route{ContactPoint: "cp"}.Prepared(),
				Contacts: map[string]alertrules.ContactPoint{"cp": {ID: "cp", Kind: kind, AllClusters: true}}, Alerts: alerts, Log: log})
		}
		// the new group has not told of it: the old one keeps it and says nothing
		got := of(log)
		if len(got) != 1 || got[0].Key == "before" || !got[0].Send || len(got[0].Active) != 1 {
			t.Fatalf("%s: before the new group has told of it: %+v", kind, got)
		}
		both := append(slices.Clone(log), sentGroup{Contact: "cp", Key: got[0].Key, Firing: []string{"a"}, SentAt: planStart.Add(time.Minute)})
		got = of(both)
		if len(got) != 1 || got[0].Key != "before" || got[0].Send != closed || len(got[0].Resolved) != 0 || len(got[0].Firing) != 0 {
			t.Fatalf("%s: once it has: %+v", kind, got)
		}
		// a row written ahead of a page has told nothing
		both[1].SentAt = time.Unix(0, 0)
		for _, g := range of(both) {
			if g.Key == "before" {
				t.Fatalf("%s: left before the new group told of it: %+v", kind, g)
			}
		}
	}
}

// An alert that moved and ends before its new group has told of it is still resolved.
func TestAMovedAlertThatEndsBeforeItsNewGroupIsResolved(t *testing.T) {
	ended := firingAlert("a", "c")
	ended.Firing = false
	got := planOf(10*time.Minute, []alert{ended}, nil, []sentGroup{{Contact: "cp", Key: "before", Firing: []string{"a"}, SentAt: planStart}})
	if len(got) != 1 || got[0].Key != "before" || !got[0].Send || len(got[0].Resolved) != 1 {
		t.Fatalf("%+v", got)
	}
}

// What a pager was not to be told of still closes its incident.
func TestAPagerIncidentIsClosedWhenTheRestIsMuted(t *testing.T) {
	ended := firingAlert("a", "c")
	ended.Firing = false
	first := planOf(time.Minute, []alert{firingAlert("a", "c")}, nil, nil)
	got := plan(planInput{Now: planStart.Add(time.Minute), Tree: alertrules.Route{ContactPoint: "cp"}.Prepared(),
		Contacts: map[string]alertrules.ContactPoint{"cp": {ID: "cp", Kind: "pagerduty", AllClusters: true}}, Alerts: []alert{ended},
		Silences: []alertrules.Silence{silenceOf("c")}, Log: []sentGroup{{Contact: "cp", Key: first[0].Key, Firing: []string{"a"}, SentAt: planStart}}})
	if len(got) != 1 || !got[0].Send || len(got[0].Resolved) != 0 || len(got[0].Firing) != 0 {
		t.Fatalf("%+v", got)
	}
}

func TestASecondSuspensionDoesNotWaitForTheInterval(t *testing.T) {
	suspended := func(fp string) alert {
		a := firingAlert(fp, "c")
		a.Labels = map[string]string{"alertname": alertrules.AlertRuleSuspended, "cluster": "Prod"}
		return a
	}
	first := planOf(time.Second, []alert{suspended("a")}, nil, nil)
	if len(first) != 1 || !first[0].Send {
		t.Fatalf("%+v", first)
	}
	log := []sentGroup{{Contact: "cp", Key: first[0].Key, Firing: []string{"a"}, SentAt: first[0].SentAt}}
	if got := planOf(2*time.Second, []alert{suspended("a"), suspended("b")}, nil, log); len(got) != 1 || !got[0].Send {
		t.Fatalf("%+v", got)
	}
}

// A contact point is told only of its clusters; an alert it was told of and may no longer hear of stays in the log
// while it fires, without a resolution.
func TestAContactPointHearsItsClustersAlone(t *testing.T) {
	log := []sentGroup{{Contact: "cp", Key: planOf(time.Minute, []alert{firingAlert("a", "one")}, nil, nil)[0].Key,
		Firing: []string{"a"}, SentAt: planStart}}
	of := func(log []sentGroup) []groupSend {
		return plan(planInput{Now: planStart.Add(5 * time.Hour), Tree: alertrules.Route{ContactPoint: "cp"}.Prepared(),
			Contacts: map[string]alertrules.ContactPoint{"cp": {ID: "cp", Clusters: []string{"two"}}},
			Alerts:   []alert{firingAlert("a", "one")}, Log: log})
	}
	for _, got := range [][]groupSend{of(nil), of(log)} {
		if len(got) != 0 {
			t.Fatalf("%+v", got)
		}
	}
}

func TestResolvedIsToldOnceAndAMutedOneNot(t *testing.T) {
	first := planOf(time.Minute, []alert{firingAlert("a", "c")}, nil, nil)
	log := []sentGroup{{Contact: "cp", Key: first[0].Key, Firing: []string{"a"}, SentAt: first[0].SentAt}}
	ended := firingAlert("a", "c")
	ended.Firing = false

	got := planOf(10*time.Minute, []alert{ended}, nil, log)
	if len(got) != 1 || !got[0].Send || len(got[0].Resolved) != 1 || len(got[0].Firing) != 0 {
		t.Fatalf("resolved: %+v", got)
	}
	got = planOf(10*time.Minute, []alert{ended}, []alertrules.Silence{silenceOf("c")}, log)
	if len(got) != 1 || got[0].Send || len(got[0].Firing) != 0 {
		t.Fatalf("a muted resolution is forgotten without a message: %+v", got)
	}
	// still firing under a silence: kept in the log, neither resolved nor told of
	if got := planOf(10*time.Hour, []alert{firingAlert("a", "c")}, []alertrules.Silence{{ClusterID: "c", StartsAt: planStart,
		EndsAt: planStart.Add(24 * time.Hour), Matchers: silenceOf("c").Matchers}}, log); len(got) != 0 {
		t.Fatalf("muted while firing: %+v", got)
	}
}
