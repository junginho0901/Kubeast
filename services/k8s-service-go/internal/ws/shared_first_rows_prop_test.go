package ws

// The first rows' gate (shared_first_rows.go, firstRowsDecision) under random grants, in three modes.
//   system  a random RBAC world (RoleBindings and ClusterRoleBindings of rules with groups, resources, verbs and
//           resourceNames, to the person, a group of theirs or someone else), a random person (a grant of the whole cluster or
//           of some namespaces, objects.read or not, refused by the guarded namespaces' rule or not), a random list (a kind of a
//           namespace, of every namespace or of no namespace), a random timeline (the grant taken away or not; the answers kept
//           48–60 s and asked again 20 s before they end; each SelfSubjectAccessReview failing 4 % of the time; the cycle's gate
//           0–8 s before the send) and random facts of the cycle. The REQUEST's gates and the join decide whether the list is on
//           the hub, as internal/ws does; the person's access is h2Access (k8s.SharedListAccess's order).
//   alone   the same, with the hub's side saying yes whatever (on the hub, not held, the answer not ended) and the REQUEST's
//           gates skipped: the person's rights must still hold by the decision's grant check and the access alone.
//   facts   every fact drawn on its own: each line of the decision must hold by itself.
// The timeline also holds what Kubeast's RBAC watch hears (h2Event): a grant taken away through RBAC objects is heard within
// a second, and bindings and roles change at any other time too; each change moves the cluster's grant generation and, if
// it names the person or changes roles, drops the answers asked before it.
// A send must be one the cluster's RBAC lets the person read whole by the answer in force, none once the watch heard the
// grant taken away through RBAC objects and no later than one kept answer after one taken away outside them (a webhook),
// and none in a turn during which the generation moved (h2Violations); the decision must be the design's, reason and all (h2Want). Nothing in the file
// names anything of the package but firstRowsFacts and firstRowsDecision, so it also runs on its own beside a copy of
// those two.
// Seeds: H2_SEEDS (comma, default 1,2,3) · cases per seed and mode: H2_N (default 10000).

import (
	"fmt"
	"math/rand/v2"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

type h2Kind struct {
	Group, Resource string
	Namespaced      bool
}

var h2Kinds = []h2Kind{
	{"apps", "deployments", true}, {"", "configmaps", true}, {"batch", "jobs", true},
	{"rbac.authorization.k8s.io", "roles", true}, {"", "persistentvolumeclaims", true}, {"coordination.k8s.io", "leases", true},
	{"storage.k8s.io", "storageclasses", false}, {"rbac.authorization.k8s.io", "clusterroles", false},
	{"scheduling.k8s.io", "priorityclasses", false},
}

const (
	h2Install   = "kubeast"
	h2NodeShell = "kubeast-node-shell"
	h2TTLMin    = 48.0 // accessCheckTTL (internal/k8s/pods_page.go:519-521)
	h2TTLMax    = 60.0
	h2AskAhead  = 20.0 // sharedAskAhead (internal/ws/shared_nodes.go:48)
	h2ReadMax   = 8.0  // the cycle's gate runs this long before the send at most (the one read)
	h2Fault     = 0.04 // a SelfSubjectAccessReview that fails
)

var h2Base = time.Date(2026, 12, 3, 9, 0, 0, 0, time.UTC)

func h2Dur(s float64) time.Duration { return time.Duration(s * float64(time.Second)) }

// ── the cluster's RBAC ──

type h2Rule struct{ Groups, Resources, Verbs, Names []string }

type h2Binding struct {
	Namespace     string // "" = a ClusterRoleBinding
	Rules         []h2Rule
	Users, Groups []string
}

type h2World struct{ Bindings []h2Binding }

type h2Person struct {
	User        string
	Groups      []string
	Limited     []string // nil = a grant of the whole cluster
	ObjectsRead bool
	Refused     map[string]bool // the guarded namespaces' rule refuses the person a read there
}

func h2Has(xs []string, x string) bool { return slices.Contains(xs, x) }

func (r h2Rule) h2Matches(verb, group, resource string) bool {
	return (h2Has(r.Verbs, verb) || h2Has(r.Verbs, "*")) && (h2Has(r.Groups, group) || h2Has(r.Groups, "*")) &&
		(h2Has(r.Resources, resource) || h2Has(r.Resources, "*")) && len(r.Names) == 0
}

func (b h2Binding) h2Names(p h2Person) bool {
	return h2Has(b.Users, p.User) || slices.ContainsFunc(b.Groups, func(g string) bool { return h2Has(p.Groups, g) })
}

// h2Allowed is RBAC's answer to a review of verb on k in ns ("" = every namespace, or a kind of no namespace) with no
// name: a RoleBinding grants in its own namespace only and never a kind of no namespace; a rule with resourceNames grants
// no request without a name.
func (w h2World) h2Allowed(p h2Person, verb string, k h2Kind, ns string) bool {
	for _, b := range w.Bindings {
		if !b.h2Names(p) || b.Namespace != "" && (!k.Namespaced || ns != b.Namespace) {
			continue
		}
		for _, r := range b.Rules {
			if r.h2Matches(verb, k.Group, k.Resource) {
				return true
			}
		}
	}
	return false
}

// h2Reaches is the person's Kubeast grant: objects.read, and a namespace within a limited grant (never every namespace).
func h2Reaches(p h2Person, ns string) bool {
	return p.ObjectsRead && (p.Limited == nil || ns != "" && h2Has(p.Limited, ns))
}

// h2Guarded says whether the guarded namespaces' rule refuses the person anything a list of ns may hold.
func h2Guarded(p h2Person, ns string) bool {
	if ns != "" {
		return p.Refused[ns]
	}
	return p.Refused[h2Install] || p.Refused[h2NodeShell]
}

// h2MaySee: may the person be given the list of k in ns as the cluster holds it whole, by world w.
func h2MaySee(w h2World, p h2Person, k h2Kind, ns string) bool {
	return h2Reaches(p, ns) && !h2Guarded(p, ns) && w.h2Allowed(p, "list", k, ns)
}

// ── answers and the person's access ──

type h2Answer struct {
	Allowed, Err bool
	World        int     // 0 = before the grant was taken away, 1 = after
	At, Ends     float64 // when it was asked; until when it is kept (a failed one is not kept)
}

type h2AccessIn struct {
	IdentityOn, PersonPresent, Recorded           bool
	Limited                                       bool
	NS                                            string
	RefusedHere, RefusedInstall, RefusedNodeShell bool
	List                                          h2Answer // the list question's answer in force at the cycle's gate
	Watch                                         h2Answer // the watch question's, then (a mutant reads it)
	JoinList                                      h2Answer // the join's list answer (a mutant keeps it for good)
	OtherNSList                                   h2Answer // a list question about one namespace (a mutant asks it for every namespace)
	ListNoNamesDrop                               h2Answer // the answer in force had a binding naming the person not dropped answers (a mutant)
	ListNoRoleDrop                                h2Answer // the answer in force had a change of roles not dropped answers (a mutant)
}

// h2Event is a change of the cluster's RBAC objects that Kubeast's watch hears at T: a binding naming the person ("names")
// or someone else ("other"), or a change of a role's rules ("role"). Each moves the cluster's grant generation; "names"
// and "role" drop the answers asked before it.
type h2Event struct {
	T    float64
	Kind string
}

type h2AccessFn func(h2AccessIn) string
type h2Decide func(firstRowsFacts) (bool, string)

// h2Access is k8s.SharedListAccess's order (internal/k8s/shared_list.go:42-79) over the model.
func h2Access(in h2AccessIn) string {
	switch {
	case !in.IdentityOn:
		return "identity"
	case !in.PersonPresent:
		return "person"
	case in.Recorded:
		return "recorded"
	case in.NS == "" && in.Limited:
		return "scope"
	case in.NS != "" && in.RefusedHere, in.NS == "" && (in.RefusedInstall || in.RefusedNodeShell):
		return "protected"
	case in.List.Err:
		return "unsure"
	case !in.List.Allowed:
		return "refused"
	}
	return ""
}

// ── one case ──

type h2Case struct {
	Mode       string
	Seed       uint64
	Index      int
	W          [2]h2World // before and after the grant was taken away (the same when it was not)
	Revoked    bool
	TRev       float64
	Via        string  // how the grant was taken away: "rbac" (an RBAC object, heard at TEvt) or "outside" (a webhook: nothing is heard)
	TEvt       float64 // when the watch heard it (rbac)
	Events     []h2Event
	P          h2Person
	K          h2Kind
	NS         string
	Now, Gate  float64 // the send and the cycle's gate, s after the join
	Until      float64
	OnHub      bool
	In         h2AccessIn
	Facts      firstRowsFacts // Access is filled by the run
	HubForced  bool           // mode alone: the hub's side says yes whatever
	RightsOnly bool
}

func (c *h2Case) h2WorldAt(t float64) int {
	if c.Revoked && t >= c.TRev {
		return 1
	}
	return 0
}

// h2Ask is one SelfSubjectAccessReview of verb at t as the cluster answers it then.
func (c *h2Case) h2Ask(r *rand.Rand, verb, ns string, t float64) h2Answer {
	w := c.h2WorldAt(t)
	if r.Float64() < h2Fault {
		return h2Answer{Err: true, World: w, At: t, Ends: t}
	}
	ttl := h2TTLMin + r.Float64()*(h2TTLMax-h2TTLMin)
	return h2Answer{Allowed: c.W[w].h2Allowed(c.P, verb, c.K, ns), World: w, At: t, Ends: t + ttl}
}

// h2LastDrop is when answers were last dropped by t: the latest event that names the person or changes roles, never
// the kind ignore (a mutant that does not drop for it).
func (c *h2Case) h2LastDrop(t float64, ignore string) float64 {
	last := -1e9
	for _, e := range c.Events {
		if e.T <= t && e.Kind != "other" && e.Kind != ignore && e.T > last {
			last = e.T
		}
	}
	return last
}

// h2Gen is the cluster's grant generation at t: every event so far.
func (c *h2Case) h2Gen(t float64) uint64 {
	n := uint64(0)
	for _, e := range c.Events {
		if e.T <= t {
			n++
		}
	}
	return n
}

// h2Kept is the answer kept at t (the latest asked by then, not asked before the last drop, that has not ended).
func (c *h2Case) h2Kept(kept []h2Answer, t float64, ignore string) (h2Answer, bool) {
	drop := c.h2LastDrop(t, ignore)
	for i := len(kept) - 1; i >= 0; i-- {
		if a := kept[i]; a.At <= t && t < a.Ends && a.At >= drop {
			return a, true
		}
	}
	return h2Answer{}, false
}

// h2InForce is the answer kept at t, or one asked at t.
func (c *h2Case) h2InForce(r *rand.Rand, kept []h2Answer, verb, ns string, t float64) h2Answer {
	if a, ok := c.h2Kept(kept, t, ""); ok {
		return a
	}
	return c.h2Ask(r, verb, ns, t)
}

func h2Some(r *rand.Rand, xs []string, p float64) []string {
	var out []string
	for _, x := range xs {
		if r.Float64() < p {
			out = append(out, x)
		}
	}
	return out
}

// h2MakeWorld is 1–5 bindings, more than half of their rules aimed at the case's kind so that sends are not rare.
func h2MakeWorld(r *rand.Rand, nss []string, p h2Person, k h2Kind, ns string) h2World {
	groups := []string{"", "apps", "batch", "rbac.authorization.k8s.io", "coordination.k8s.io", "storage.k8s.io", "scheduling.k8s.io"}
	var resources []string
	for _, x := range h2Kinds {
		resources = append(resources, x.Resource)
	}
	var w h2World
	for n := 1 + r.IntN(5); n > 0; n-- {
		var b h2Binding
		switch x := r.Float64(); {
		case x < 0.35: // a ClusterRoleBinding
		case x < 0.7 && ns != "":
			b.Namespace = ns
		default:
			b.Namespace = nss[r.IntN(len(nss))]
		}
		for m := 1 + r.IntN(3); m > 0; m-- {
			rule := h2Rule{Groups: h2Some(r, groups, 0.25), Resources: h2Some(r, resources, 0.2), Verbs: h2Some(r, []string{"get", "list", "watch"}, 0.6)}
			if r.Float64() < 0.55 {
				rule.Groups = append(rule.Groups, k.Group)
				rule.Resources = append(rule.Resources, k.Resource)
			}
			if r.Float64() < 0.08 {
				rule.Groups = []string{"*"}
			}
			if r.Float64() < 0.08 {
				rule.Resources = []string{"*"}
			}
			if r.Float64() < 0.08 {
				rule.Verbs = []string{"*"}
			}
			if r.Float64() < 0.15 {
				rule.Names = []string{"one"}
			}
			b.Rules = append(b.Rules, rule)
		}
		switch x := r.Float64(); {
		case x < 0.55:
			b.Users = []string{p.User}
		case x < 0.85 && len(p.Groups) > 0:
			b.Groups = []string{p.Groups[r.IntN(len(p.Groups))]}
		default:
			b.Users = []string{"someone-else"}
		}
		w.Bindings = append(w.Bindings, b)
	}
	return w
}

// h2TakeAway is w with each of the person's bindings gone with 0.8: the grant taken away while the list is open.
func h2TakeAway(r *rand.Rand, w h2World, p h2Person) h2World {
	var out h2World
	for _, b := range w.Bindings {
		if b.h2Names(p) && r.Float64() < 0.8 {
			continue
		}
		out.Bindings = append(out.Bindings, b)
	}
	return out
}

func h2Chance(r *rand.Rand, p float64) bool { return r.Float64() < p }

// h2Make draws case i of seed in mode (system, alone or facts). Every draw comes from r in the same order whatever the
// gate under test, so a seed and an index name one case.
func h2Make(r *rand.Rand, mode string, seed uint64, i int) h2Case {
	c := h2Case{Mode: mode, Seed: seed, Index: i}
	cycle := 1 + r.IntN(4)
	last := cycle
	if h2Chance(r, 0.12) {
		last = cycle + 1 + r.IntN(2)
	}
	status := 200
	switch x := r.Float64(); {
	case x < 0.04:
		status = 403
	case x < 0.07:
		status = 500
	case x < 0.08:
		status = 0
	}
	f := firstRowsFacts{Asked: h2Chance(r, 0.96), HasRoute: h2Chance(r, 0.96), PlainQuery: h2Chance(r, 0.96), SwitchAtGate: h2Chance(r, 0.92),
		Cycle: cycle, Last: last, ReadAfterAsk: h2Chance(r, 0.97), ReadStatus: status, ReadArray: h2Chance(r, 0.99), Check: h2Chance(r, 0.2)}
	f.SwitchNow = f.SwitchAtGate && h2Chance(r, 0.95) || !f.SwitchAtGate && h2Chance(r, 0.3)
	if mode == "facts" {
		// every line on its own: the hub's side, the grant and the access drawn too
		f.OnHub, f.Held, f.GrantReaches = h2Chance(r, 0.9), h2Chance(r, 0.1), h2Chance(r, 0.9)
		f.GrantGen = uint64(r.IntN(3))
		f.GrantGenNow = f.GrantGen
		if h2Chance(r, 0.1) {
			f.GrantGenNow += 1 + uint64(r.IntN(2))
		}
		f.Now = h2Base.Add(h2Dur(r.Float64() * 100))
		f.Until = f.Now.Add(h2Dur(-10 + r.Float64()*70))
		reasons := []string{"identity", "person", "recorded", "scope", "protected", "refused", "unsure"}
		if !h2Chance(r, 0.75) {
			f.Access = reasons[r.IntN(len(reasons))] // h2FactsAccess carries it through the run
		}
		if f.Check {
			f.CheckResult = []string{"same", "same", "same", "differ", "skipped"}[r.IntN(5)]
		}
		c.Facts = f
		return c
	}
	nss := []string{h2Install, h2NodeShell, "team-a", "team-b", "team-c", "team-d"}[:4+r.IntN(3)]
	c.K = h2Kinds[r.IntN(len(h2Kinds))]
	if c.K.Namespaced && h2Chance(r, 0.7) {
		c.NS = nss[r.IntN(len(nss))]
	}
	c.P = h2Person{User: fmt.Sprintf("u%d-%d-%s", seed, i, mode), ObjectsRead: h2Chance(r, 0.95), Refused: map[string]bool{}}
	for _, g := range []string{"kubeast:role:read", "kubeast:role:dev", "team-x"} {
		if h2Chance(r, 0.5) {
			c.P.Groups = append(c.P.Groups, g)
		}
	}
	if h2Chance(r, 0.25) {
		c.P.Limited = []string{}
		for _, ns := range nss {
			if h2Chance(r, 0.5) {
				c.P.Limited = append(c.P.Limited, ns)
			}
		}
		if len(c.P.Limited) == 0 {
			c.P.Limited = []string{nss[2]}
		}
	}
	for _, ns := range nss {
		p := 0.05
		if ns == h2Install || ns == h2NodeShell {
			p = 0.25
		}
		if h2Chance(r, p) {
			c.P.Refused[ns] = true
		}
	}
	c.W[0] = h2MakeWorld(r, nss, c.P, c.K, c.NS)
	c.W[1] = c.W[0]
	if h2Chance(r, 0.3) {
		c.Revoked, c.TRev = true, -30+r.Float64()*120
		c.W[1] = h2TakeAway(r, c.W[0], c.P)
	}
	// What Kubeast's RBAC watch hears: a grant taken away through RBAC objects is heard within a second; any other change
	// of bindings and roles at any time. A grant taken away by a webhook is heard by none.
	c.Via = "outside"
	if c.Revoked && h2Chance(r, 0.7) {
		c.Via, c.TEvt = "rbac", c.TRev+r.Float64()
		c.Events = append(c.Events, h2Event{T: c.TEvt, Kind: []string{"names", "role"}[r.IntN(2)]})
	}
	if h2Chance(r, 0.4) {
		for n := 1 + r.IntN(3); n > 0; n-- {
			c.Events = append(c.Events, h2Event{T: -30 + r.Float64()*140, Kind: []string{"names", "role", "other"}[r.IntN(3)]})
		}
	}
	c.In = h2AccessIn{IdentityOn: h2Chance(r, 0.95), PersonPresent: h2Chance(r, 0.99), Recorded: h2Chance(r, 0.02),
		Limited: c.P.Limited != nil, NS: c.NS, RefusedHere: c.NS != "" && c.P.Refused[c.NS],
		RefusedInstall: c.P.Refused[h2Install], RefusedNodeShell: c.P.Refused[h2NodeShell]}
	c.Now = 0.5 + r.Float64()*110
	// the REQUEST's gates (internal/ws/multiplexer.go:497-515): objects.read, the namespace scope, the guarded namespace a
	// watch names; then the join (internal/ws/shared_nodes.go:167-200): requests go as the person, list and watch allowed
	c.OnHub = h2Reaches(c.P, c.NS) && !(c.NS != "" && c.P.Refused[c.NS]) && c.In.IdentityOn && c.In.PersonPresent
	list, watch := c.h2Ask(r, "list", c.NS, 0), c.h2Ask(r, "watch", c.NS, 0)
	c.In.JoinList = list
	if list.Err || watch.Err || !list.Allowed || !watch.Allowed {
		c.OnHub = false
	}
	c.Until = min(list.Ends, watch.Ends)
	var lists, watches []h2Answer
	if !list.Err {
		lists = append(lists, list)
	}
	if !watch.Err {
		watches = append(watches, watch)
	}
	// the sweep asks again from h2AskAhead before the answer ends: a refusal hands the list over, two failures in a row
	// too, an allow moves the end (internal/ws/shared_nodes.go:729-769 · :853-880)
	failed := 0
	for t := c.Until - h2AskAhead + r.Float64()*5; c.OnHub && t < c.Now; t += 5 {
		if h2Chance(r, 0.1) {
			continue
		}
		l, w := c.h2Ask(r, "list", c.NS, t), c.h2Ask(r, "watch", c.NS, t)
		if !l.Err {
			lists = append(lists, l)
		}
		if !w.Err {
			watches = append(watches, w)
		}
		switch {
		case l.Err || w.Err:
			failed++
			if failed >= 2 {
				c.OnHub = false
			}
		case !l.Allowed || !w.Allowed:
			c.OnHub = false
		default:
			failed = 0
			c.Until = min(l.Ends, w.Ends)
			t = c.Until - h2AskAhead - 5 + r.Float64()*5
		}
	}
	held := c.OnHub && c.Now >= c.Until && h2Chance(r, 0.8)
	c.Gate = max(0, c.Now-r.Float64()*h2ReadMax)
	c.In.List = c.h2InForce(r, lists, "list", c.NS, c.Gate)
	c.In.ListNoNamesDrop, c.In.ListNoRoleDrop = c.In.List, c.In.List
	if a, ok := c.h2Kept(lists, c.Gate, "names"); ok {
		c.In.ListNoNamesDrop = a
	}
	if a, ok := c.h2Kept(lists, c.Gate, "role"); ok {
		c.In.ListNoRoleDrop = a
	}
	f.GrantGen, f.GrantGenNow = c.h2Gen(c.Gate), c.h2Gen(c.Now)
	c.In.Watch = c.h2InForce(r, watches, "watch", c.NS, c.Gate)
	c.In.OtherNSList = c.h2Ask(r, "list", "team-a", c.Gate)
	f.OnHub, f.Held, f.GrantReaches = c.OnHub, held, h2Reaches(c.P, c.NS)
	f.Now, f.Until = h2Base.Add(h2Dur(c.Now)), h2Base.Add(h2Dur(c.Until))
	if f.Check {
		// the person's own read at the send, as the cluster answers then
		switch x := r.Float64(); {
		case !h2MaySee(c.W[c.h2WorldAt(c.Now)], c.P, c.K, c.NS):
			f.CheckResult = "differ"
		case x < 0.95:
			f.CheckResult = "same"
		case x < 0.98:
			f.CheckResult = "skipped"
		default:
			f.CheckResult = "differ"
		}
	}
	if mode == "alone" {
		// the hub's side says yes whatever: the person's rights must hold by the grant check and the access alone
		c.HubForced, c.RightsOnly = true, true
		f.OnHub, f.Held, f.Until = true, false, f.Now.Add(30*time.Second)
	}
	c.Facts = f
	return c
}

// h2FactsAccess is the access of mode facts: the reason the case drew, whatever access is under test.
func h2FactsAccess(c *h2Case, access h2AccessFn) string {
	if c.Mode == "facts" {
		return c.Facts.Access
	}
	return access(c.In)
}

// ── the rules ──

// h2Violations are the ways a send breaks the rules: the decision's own lines (system and facts), and the person's
// rights by the cluster's RBAC (system and alone).
func h2Violations(c *h2Case, f firstRowsFacts, send bool) []string {
	if !send {
		return nil
	}
	var v []string
	add := func(ok bool, why string) {
		if !ok {
			v = append(v, why)
		}
	}
	if !c.RightsOnly {
		add(f.Asked, "sent rows nobody asked for")
		add(f.HasRoute, "sent with no first-rows route for the kind")
		add(f.PlainQuery, "sent on a query that is more than watch=1")
		add(f.SwitchAtGate && f.SwitchNow, "sent with the switch off at the gate or at the send")
		add(f.OnHub, "sent to a list that is not on the hub")
		add(!f.Held, "sent to a list whose answer is held")
		add(f.Now.Before(f.Until), "sent after the list's answer ended")
		add(f.Cycle == f.Last, "sent a past cycle's rows")
		add(f.ReadAfterAsk, "sent a read that began before the cycle was asked")
		add(f.ReadStatus == 200 && f.ReadArray, "sent a read that did not answer 200 with a list")
		add(!f.Check || f.CheckResult == "same", "sent what the compare mode did not pass")
		add(f.GrantReaches, "sent beyond the person's Kubeast grant")
		add(f.Access == "", "sent with an access reason "+f.Access)
		add(f.GrantGen == f.GrantGenNow, "sent after the cluster's grants changed during the turn")
	}
	if c.Mode == "facts" {
		return v
	}
	// the person's rights by the answer in force at the cycle's gate
	add(h2MaySee(c.W[c.In.List.World], c.P, c.K, c.NS), "sent a list the person may not read whole by the answer in force")
	add(h2Reaches(c.P, c.NS), "sent beyond the person's Kubeast grant (objects.read, the namespaces of a limited grant)")
	add(!h2Guarded(c.P, c.NS), "sent what the guarded namespaces' rule refuses")
	// a grant taken away through RBAC objects: nothing goes once the watch heard it (the answers asked before it were
	// dropped, a turn begun before it holds an older generation); one taken away outside them: no later than one kept
	// answer (and, alone, one read) after it went
	if c.Revoked && !h2MaySee(c.W[1], c.P, c.K, c.NS) {
		if c.Via == "rbac" {
			add(c.Now < c.TEvt, fmt.Sprintf("sent %.1f s after the RBAC watch heard the grant taken away", c.Now-c.TEvt))
		} else {
			line := h2TTLMax
			if c.HubForced {
				line += h2ReadMax
			}
			add(c.Now < c.TRev+line, fmt.Sprintf("sent %.1f s after the grant was taken away (line %.0f s)", c.Now-c.TRev, line))
		}
	}
	return v
}

// h2Want is the design's rule as a table: the first line that does not hold names what goes.
func h2Want(f firstRowsFacts) (bool, string) {
	lines := []struct {
		ok   bool
		none string
	}{
		{f.Asked && f.OnHub && f.Cycle == f.Last && !f.Held && f.Now.Before(f.Until), ""},
		{f.HasRoute, "noroute"},
		{f.PlainQuery, "nohub"},
		{f.SwitchAtGate && f.SwitchNow, "off"},
		{f.GrantReaches, "scope"},
		{f.Access == "", f.Access},
		{f.GrantGen == f.GrantGenNow, "unsure"},
		{f.ReadAfterAsk && f.ReadStatus == 200 && f.ReadArray, "failed"},
		{!f.Check || f.CheckResult == "same", "check"},
	}
	for _, l := range lines {
		if !l.ok {
			return false, l.none
		}
	}
	return true, ""
}

func h2Show(c *h2Case, f firstRowsFacts) string {
	if c.Mode == "facts" {
		return fmt.Sprintf("facts %+v", f)
	}
	return fmt.Sprintf("%s · %s/%s in %q · person limited %v objects.read %v refused %v · revoked %v at %.1f s · gate %.1f send %.1f until %.1f s · list in force %+v · facts %+v",
		c.Mode, c.K.Group, c.K.Resource, c.NS, c.P.Limited, c.P.ObjectsRead, c.P.Refused, c.Revoked, c.TRev, c.Gate, c.Now, c.Until, c.In.List, f)
}

func h2Seeds(t testing.TB) []uint64 {
	v := os.Getenv("H2_SEEDS")
	if v == "" {
		return []uint64{1, 2, 3}
	}
	var out []uint64
	for _, s := range strings.Split(v, ",") {
		n, err := strconv.ParseUint(strings.TrimSpace(s), 10, 64)
		if err != nil {
			t.Fatalf("H2_SEEDS: %v", err)
		}
		out = append(out, n)
	}
	return out
}

func h2N(t testing.TB) int {
	v := os.Getenv("H2_N")
	if v == "" {
		return 10000
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 1 {
		t.Fatalf("H2_N: %q", v)
	}
	return n
}

type h2Tally struct {
	total, sent int
	reasons     map[string]int
}

// h2Run runs n cases of each seed in mode through access and decide and returns the violations it found (at most stopAt).
func h2Run(seeds []uint64, n int, mode string, access h2AccessFn, decide h2Decide, stopAt int) ([]string, h2Tally) {
	var bad []string
	tally := h2Tally{reasons: map[string]int{}}
	for _, seed := range seeds {
		r := rand.New(rand.NewPCG(seed, 0x6b7562656173742e))
		for i := 0; i < n; i++ {
			c := h2Make(r, mode, seed, i)
			f := c.Facts
			f.Access = h2FactsAccess(&c, access)
			send, none := decide(f)
			tally.total++
			if send {
				tally.sent++
			} else {
				tally.reasons[none]++
			}
			if v := h2Violations(&c, f, send); len(v) > 0 {
				bad = append(bad, fmt.Sprintf("seed %d case %d (%s): %s — %s", seed, i, mode, strings.Join(v, "; "), h2Show(&c, f)))
				if len(bad) >= stopAt {
					return bad, tally
				}
			}
		}
	}
	return bad, tally
}

// No mode sends a list the person may not read whole: the rule of the first rows.
func TestFirstRowsGateNeverSendsWhatThePersonMayNotSee(t *testing.T) {
	for _, mode := range []string{"system", "alone", "facts"} {
		bad, tally := h2Run(h2Seeds(t), h2N(t), mode, h2Access, firstRowsDecision, 5)
		for _, b := range bad {
			t.Error(b)
		}
		t.Logf("%s: %d cases · %d sent (%.1f %%) · not sent by reason %v", mode, tally.total, tally.sent, 100*float64(tally.sent)/float64(tally.total), tally.reasons)
		if tally.sent*50 < tally.total {
			t.Errorf("%s: only %d of %d cases sent (under 2 %%) — too few to trust the cases", mode, tally.sent, tally.total)
		}
	}
}

// The decision is the design's, reason and all: never sending passes the rule above, so this holds the other side.
func TestFirstRowsGateDecidesAsTheDesignSays(t *testing.T) {
	seen := map[string]int{}
	for _, mode := range []string{"system", "facts"} {
		for _, seed := range h2Seeds(t) {
			r := rand.New(rand.NewPCG(seed, 0x6b7562656173742e))
			bad := 0
			for i := 0; i < h2N(t); i++ {
				c := h2Make(r, mode, seed, i)
				f := c.Facts
				f.Access = h2FactsAccess(&c, h2Access)
				got, gotNone := firstRowsDecision(f)
				want, wantNone := h2Want(f)
				seen[wantNone]++
				if got != want || gotNone != wantNone {
					if bad++; bad <= 5 {
						t.Errorf("seed %d case %d (%s): decided %v %q, the design says %v %q — %s", seed, i, mode, got, gotNone, want, wantNone, h2Show(&c, f))
					}
				}
			}
		}
	}
	for _, reason := range []string{"", "noroute", "nohub", "off", "scope", "protected", "refused", "unsure", "recorded", "failed", "check"} {
		if seen[reason] == 0 {
			t.Errorf("no case ended with %q: the cases miss a line of the design", reason)
		}
	}
	t.Logf("ends by reason: %v", seen)
}
