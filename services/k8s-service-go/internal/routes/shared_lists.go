package routes

import "github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"

// sharedListRoutes are the list screens' reads handler.SharedList wraps (features.sharedWatch.listReads), each with
// the kind of sharedwatch.Kinds whose switch it follows and its API group: a list of one namespace and of every
// namespace for a namespaced kind, the list for a kind of no namespace. Each handler reads the route at most (a read
// with any parameter but cluster and force_refresh, as the PVC lists' usage, which reads Prometheus, goes as the
// person), reads the cluster through the clientset or the dynamic list reads (the discovery it needs is read once for
// everyone as Kubeast itself), writes no audit row and builds its rows from the objects alone, so one read as
// kubeast:cache gives the bytes a person's own read would. The routes of a kind a cluster may not serve are registered
// behind handler.ListIfServed, which sharedReadRouter.With keeps outside the sharing. TestEverySharedListKindHasItsRoutesOrAReason holds every kind to this table or
// notSharedListKinds, and TestASharedListIsWhatEachPersonsOwnReadGives each route's bytes to the person's.
var sharedListRoutes = map[string]handler.ListShare{
	"/api/v1/namespaces/{namespace}/deployments":     {Kind: "deployments", Group: "apps"},
	"/api/v1/deployments/all":                        {Kind: "deployments", Group: "apps"},
	"/api/v1/namespaces/{namespace}/statefulsets":    {Kind: "statefulsets", Group: "apps"},
	"/api/v1/statefulsets/all":                       {Kind: "statefulsets", Group: "apps"},
	"/api/v1/namespaces/{namespace}/daemonsets":      {Kind: "daemonsets", Group: "apps"},
	"/api/v1/daemonsets/all":                         {Kind: "daemonsets", Group: "apps"},
	"/api/v1/namespaces/{namespace}/replicasets":     {Kind: "replicasets", Group: "apps"},
	"/api/v1/replicasets/all":                        {Kind: "replicasets", Group: "apps"},
	"/api/v1/namespaces/{namespace}/jobs":            {Kind: "jobs", Group: "batch"},
	"/api/v1/jobs/all":                               {Kind: "jobs", Group: "batch"},
	"/api/v1/namespaces/{namespace}/cronjobs":        {Kind: "cronjobs", Group: "batch"},
	"/api/v1/cronjobs/all":                           {Kind: "cronjobs", Group: "batch"},
	"/api/v1/namespaces/{namespace}/configmaps":      {Kind: "configmaps"},
	"/api/v1/configmaps/all":                         {Kind: "configmaps"},
	"/api/v1/namespaces/{namespace}/services":        {Kind: "services"},
	"/api/v1/services/all":                           {Kind: "services"},
	"/api/v1/namespaces/{namespace}/endpoints":       {Kind: "endpoints"},
	"/api/v1/endpoints/all":                          {Kind: "endpoints"},
	"/api/v1/namespaces/{namespace}/endpointslices":  {Kind: "endpointslices", Group: "discovery.k8s.io"},
	"/api/v1/endpointslices/all":                     {Kind: "endpointslices", Group: "discovery.k8s.io"},
	"/api/v1/namespaces/{namespace}/ingresses":       {Kind: "ingresses", Group: "networking.k8s.io"},
	"/api/v1/ingresses/all":                          {Kind: "ingresses", Group: "networking.k8s.io"},
	"/api/v1/namespaces/{namespace}/networkpolicies": {Kind: "networkpolicies", Group: "networking.k8s.io"},
	"/api/v1/networkpolicies/all":                    {Kind: "networkpolicies", Group: "networking.k8s.io"},
	"/api/v1/namespaces/{namespace}/serviceaccounts": {Kind: "serviceaccounts"},
	"/api/v1/serviceaccounts/all":                    {Kind: "serviceaccounts"},
	"/api/v1/namespaces/{namespace}/roles":           {Kind: "roles", Group: "rbac.authorization.k8s.io"},
	"/api/v1/roles/all":                              {Kind: "roles", Group: "rbac.authorization.k8s.io"},
	"/api/v1/namespaces/{namespace}/rolebindings":    {Kind: "rolebindings", Group: "rbac.authorization.k8s.io"},
	"/api/v1/rolebindings/all":                       {Kind: "rolebindings", Group: "rbac.authorization.k8s.io"},
	"/api/v1/namespaces/{namespace}/hpas":            {Kind: "horizontalpodautoscalers", Group: "autoscaling"},
	"/api/v1/hpas/all":                               {Kind: "horizontalpodautoscalers", Group: "autoscaling"},
	"/api/v1/namespaces/{namespace}/pdbs":            {Kind: "poddisruptionbudgets", Group: "policy"},
	"/api/v1/pdbs/all":                               {Kind: "poddisruptionbudgets", Group: "policy"},
	"/api/v1/namespaces/{namespace}/resourcequotas":  {Kind: "resourcequotas"},
	"/api/v1/resourcequotas/all":                     {Kind: "resourcequotas"},
	"/api/v1/namespaces/{namespace}/limitranges":     {Kind: "limitranges"},
	"/api/v1/limitranges/all":                        {Kind: "limitranges"},
	"/api/v1/namespaces/{namespace}/leases":          {Kind: "leases", Group: "coordination.k8s.io"},
	"/api/v1/leases/all":                             {Kind: "leases", Group: "coordination.k8s.io"},
	"/api/v1/namespaces/{namespace}/pvcs":            {Kind: "persistentvolumeclaims"},
	"/api/v1/pvcs":                                   {Kind: "persistentvolumeclaims"},

	"/api/v1/pvs":                             {Kind: "persistentvolumes"},
	"/api/v1/storageclasses":                  {Kind: "storageclasses", Group: "storage.k8s.io"},
	"/api/v1/volumeattachments":               {Kind: "volumeattachments", Group: "storage.k8s.io"},
	"/api/v1/ingressclasses":                  {Kind: "ingressclasses", Group: "networking.k8s.io"},
	"/api/v1/priorityclasses":                 {Kind: "priorityclasses", Group: "scheduling.k8s.io"},
	"/api/v1/runtimeclasses":                  {Kind: "runtimeclasses", Group: "node.k8s.io"},
	"/api/v1/crds":                            {Kind: "customresourcedefinitions", Group: "apiextensions.k8s.io"},
	"/api/v1/validatingwebhookconfigurations": {Kind: "validatingwebhookconfigurations", Group: "admissionregistration.k8s.io"},
	"/api/v1/mutatingwebhookconfigurations":   {Kind: "mutatingwebhookconfigurations", Group: "admissionregistration.k8s.io"},
	"/api/v1/clusterroles":                    {Kind: "clusterroles", Group: "rbac.authorization.k8s.io"},
	"/api/v1/clusterrolebindings":             {Kind: "clusterrolebindings", Group: "rbac.authorization.k8s.io"},

	"/api/v1/namespaces/{namespace}/vpas":                   {Kind: "verticalpodautoscalers", Group: "autoscaling.k8s.io"},
	"/api/v1/vpas/all":                                      {Kind: "verticalpodautoscalers", Group: "autoscaling.k8s.io"},
	"/api/v1/namespaces/{namespace}/gateways":               {Kind: "gateways", Group: "gateway.networking.k8s.io"},
	"/api/v1/gateways/all":                                  {Kind: "gateways", Group: "gateway.networking.k8s.io"},
	"/api/v1/gatewayclasses":                                {Kind: "gatewayclasses", Group: "gateway.networking.k8s.io"},
	"/api/v1/namespaces/{namespace}/httproutes":             {Kind: "httproutes", Group: "gateway.networking.k8s.io"},
	"/api/v1/httproutes/all":                                {Kind: "httproutes", Group: "gateway.networking.k8s.io"},
	"/api/v1/namespaces/{namespace}/grpcroutes":             {Kind: "grpcroutes", Group: "gateway.networking.k8s.io"},
	"/api/v1/grpcroutes/all":                                {Kind: "grpcroutes", Group: "gateway.networking.k8s.io"},
	"/api/v1/namespaces/{namespace}/referencegrants":        {Kind: "referencegrants", Group: "gateway.networking.k8s.io"},
	"/api/v1/referencegrants/all":                           {Kind: "referencegrants", Group: "gateway.networking.k8s.io"},
	"/api/v1/namespaces/{namespace}/backendtlspolicies":     {Kind: "backendtlspolicies", Group: "gateway.networking.k8s.io"},
	"/api/v1/backendtlspolicies/all":                        {Kind: "backendtlspolicies", Group: "gateway.networking.k8s.io"},
	"/api/v1/deviceclasses":                                 {Kind: "deviceclasses", Group: "resource.k8s.io"},
	"/api/v1/namespaces/{namespace}/resourceclaims":         {Kind: "resourceclaims", Group: "resource.k8s.io"},
	"/api/v1/resourceclaims/all":                            {Kind: "resourceclaims", Group: "resource.k8s.io"},
	"/api/v1/namespaces/{namespace}/resourceclaimtemplates": {Kind: "resourceclaimtemplates", Group: "resource.k8s.io"},
	"/api/v1/resourceclaimtemplates/all":                    {Kind: "resourceclaimtemplates", Group: "resource.k8s.io"},
	"/api/v1/resourceslices":                                {Kind: "resourceslices", Group: "resource.k8s.io"},
}

// notSharedListKinds are the kinds of sharedwatch.Kinds whose list reads are not in sharedListRoutes, and why.
var notSharedListKinds = map[string]string{
	"pods":       "the Pods page reads the overview informers' rows (pods/page), and the other pod lists share by claims (sharedReadRoutes)",
	"events":     "the event lists are read once as kubeast:cache for everyone who may list them already (eventWindowFor)",
	"namespaces": "the namespace list comes from the overview informers for everyone who may list namespaces (cachedNamespaces)",
}
