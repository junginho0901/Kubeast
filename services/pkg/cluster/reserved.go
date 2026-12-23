package cluster

// reservedIDs are the names of fixed paths under /api/v1/clusters: chi matches a static segment before {id}, so a cluster
// with one of them as its id could not be reached through its own routes (GET /clusters/register-codes/stores would be the
// code route, not the cluster's stores).
var reservedIDs = map[string]bool{
	"register-code":  true,
	"register-codes": true,
	"validate":       true,
	"target-rbac":    true,
}

// ReservedID says whether a cluster id is one of those paths.
func ReservedID(id string) bool { return reservedIDs[id] }
