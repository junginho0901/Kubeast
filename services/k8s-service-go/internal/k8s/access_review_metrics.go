package k8s

import "github.com/prometheus/client_golang/prometheus"

// accessReviewMetrics count the reviews the remembered access checks send (mayDo, askAsGroups) by whom they are asked
// as; summed over clusters, never by cluster, user or route.
type accessReviewMetrics struct {
	sent               *prometheus.CounterVec
	asPerson, byGroups prometheus.Counter
}

func newAccessReviewMetrics() *accessReviewMetrics {
	sent := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name:        "kubeast_k8s_access_reviews_total",
		Help:        "SelfSubjectAccessReviews the remembered access checks sent to a cluster, by whom they were asked as: the person, or the groups of the people an allowed read check is shared by.",
		ConstLabels: prometheus.Labels{"service": "k8s"},
	}, []string{"asked_as"})
	return &accessReviewMetrics{sent: sent, asPerson: sent.WithLabelValues("person"), byGroups: sent.WithLabelValues("groups")}
}

var accessReviews = newAccessReviewMetrics()

// Why remembered access answers were dropped before they ended (kubeast_k8s_access_answers_dropped_total).
const (
	droppedBinding = "binding" // a RoleBinding or ClusterRoleBinding named the people or groups they were asked as
	droppedRole    = "role"    // a Role's or ClusterRole's rules changed, or it was deleted: the answers its rules covered
	droppedSync    = "sync"    // the RBAC watch came into step: what was answered before it was not covered by it
	droppedRefused = "refused" // the cluster refused a person's own read that an answer had let in
	droppedBroad   = "broad"   // one change dropped more than broadDropAnswers answers (counted once per such change)
)

// broadDropAnswers is how many answers one change of RBAC may drop before it is counted and logged as broad.
const broadDropAnswers = 2000

// accessAnswersDropped counts the answers dropped before their end, by why. A CounterVec: it holds a value only for a
// reason that happened, and the RBAC watch that makes most of them runs where auth.impersonation is on.
var accessAnswersDropped = prometheus.NewCounterVec(prometheus.CounterOpts{
	Name:        "kubeast_k8s_access_answers_dropped_total",
	Help:        "Remembered access answers dropped before they ended, by why: a binding named their people or groups, a role's rules changed, the RBAC watch came into step, the cluster refused a read they had let in, or one change dropped a great many (broad, once per change).",
	ConstLabels: prometheus.Labels{"service": "k8s"},
}, []string{"reason"})

// grantWatchUp is 1 while a cluster's RBAC watch is in step and 0 while it started and is not, or kubeast:cache may not
// read RBAC (the answers then end by their time). A GaugeVec: a cluster has a series from the first check that asked its
// watch to start until the watch ends idle or with the cluster's bundle.
var grantWatchUp = prometheus.NewGaugeVec(prometheus.GaugeOpts{
	Name:        "kubeast_grant_watch_up",
	Help:        "1 while the RBAC watch of a cluster is in step, 0 while it is not or kubeast:cache may not read RBAC.",
	ConstLabels: prometheus.Labels{"service": "k8s"},
}, []string{"cluster"})

// AccessReviewCollectors are the access review counts, for the service's registry.
func AccessReviewCollectors() []prometheus.Collector {
	return []prometheus.Collector{accessReviews.sent, accessAnswersDropped, grantWatchUp, followEnds, followGauges{}}
}
