package routes

// WriteBodies are the write routes whose handlers read a JSON body, with jsonbody.Decode, which refuses a field the
// handler does not read. Every other POST, PUT, PATCH and DELETE route reads none and refuses a body naming a field
// before its handler runs (jsonbody.NoFieldsOutside in RegisterRole). TestEveryWriteRouteRefusesAFieldItDoesNotRead
// holds each route to the side it is on.
var WriteBodies = map[string]bool{
	"POST /api/v1/namespaces/{namespace}/optimization/resize":          true,
	"POST /api/v1/hygiene/signoff":                                     true,
	"PUT /api/v1/sharedwatch/off":                                      true,
	"POST /api/v1/namespaces":                                          true,
	"POST /api/v1/namespaces/{namespace}/yaml/apply":                   true,
	"POST /api/v1/nodes/{name}/yaml/apply":                             true,
	"POST /api/v1/resources/yaml/apply":                                true,
	"POST /api/v1/resources/yaml/create":                               true,
	"POST /api/v1/resources/yaml/preview":                              true,
	"POST /api/v1/alertstore/silences":                                 true,
	"POST /api/v1/alerting/rules/check":                                true,
	"POST /api/v1/alerting/rules/export":                               true,
	"PUT /api/v1/alerting/rules/{namespace}/{name}":                    true,
	"PUT /api/v1/alerting/receivers/{namespace}/{name}":                true,
	"POST /api/v1/alertengine/rules":                                   true,
	"POST /api/v1/alertengine/rules/preview":                           true,
	"PUT /api/v1/alertengine/rules/{id}":                               true,
	"PUT /api/v1/alertengine/rules/{id}/enabled":                       true,
	"POST /api/v1/alertengine/silences":                                true,
	"POST /api/v1/alertengine/contact-points":                          true,
	"PUT /api/v1/alertengine/contact-points/{id}":                      true,
	"PUT /api/v1/alertengine/policy":                                   true,
	"POST /api/v1/helm/releases/{namespace}/{name}/diff":               true,
	"POST /api/v1/helm/releases/{namespace}/{name}/rollback":           true,
	"PUT /api/v1/helm/releases/{namespace}/{name}/values":              true,
	"POST /api/v1/namespaces/{namespace}/deployments/{name}/rollback":  true,
	"POST /api/v1/namespaces/{namespace}/statefulsets/{name}/rollback": true,
	"POST /api/v1/namespaces/{namespace}/daemonsets/{name}/rollback":   true,
	"PATCH /api/v1/namespaces/{namespace}/deployments/{name}/scale":    true,
	"PATCH /api/v1/namespaces/{namespace}/statefulsets/{name}/scale":   true,
	"PATCH /api/v1/namespaces/{namespace}/deployments/{name}/image":    true,
	"PATCH /api/v1/namespaces/{namespace}/statefulsets/{name}/image":   true,
	"PATCH /api/v1/namespaces/{namespace}/daemonsets/{name}/image":     true,
	"PATCH /api/v1/namespaces/{namespace}/cronjobs/{name}/suspend":     true,
}
