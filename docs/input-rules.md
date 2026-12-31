**English** | [한국어](ko/input-rules.md)

# Input rules

The gateway and the chart's services validate incoming requests. The services are auth-service, k8s-service, session-service, ai-service, tool-server and, with the dashboards module on, dashboards-service. Each table identifies the input and the code that checks it.

- Services enforce these rules even if the request comes directly to the API without a browser.
- Invalid input leaves the system unchanged. The service returns 400 unless the row specifies another status. FastAPI returns 422 for a body or query parameter that fails validation.
- The code defines the rules. File and line references point to the revision used to check them. If a pull request changes a rule, update its entry here.
- tool-server's `TestInputRulesPageMatchesToolArgumentChecks` and auth-service's `TestInputRulesPageNumbers` check that the documented numbers match the code.
- No service reads `multipart/form-data` request bodies. With `ai.attachments` enabled (off by default), the two chat routes accept question attachments as base64 in the JSON body. The next section gives their request limits.
- A "printable" character is U+0020 or higher, excluding U+007F. Byte limits count UTF-8 bytes. Character limits count Unicode code points, so a Hangul syllable counts as one.

## 1. Every request

| Input | Rule | Code |
| --- | --- | --- |
| Body, auth-service | The limit is 1 MiB (`MAX_REQUEST_BODY_BYTES`). A read past the limit fails. The service returns 413 with the limit and closes the connection. | `services/pkg/limits/body.go:27-42`, `services/auth-service-go/cmd/server/main.go:389`, `services/auth-service-go/internal/config/config.go:459` |
| Body, k8s-service | At most 4 MiB (`MAX_REQUEST_BODY_BYTES`), the same way | `services/k8s-service-go/cmd/server/main.go:573`, `services/k8s-service-go/internal/config/config.go:381` |
| Body, session-service | At most 1 MiB, the same way | `services/session-service-go/cmd/server/main.go:141`, `services/pkg/limits/body.go:19` |
| Body, ai-service | ai-service returns 413 above 1 MiB (`MAX_REQUEST_BODY_BYTES`). With `ai.attachments.enabled`, the two chat routes (`/api/v1/ai/sessions/{id}/chat` and `/api/v1/ai/sessions/{id}/floating-chat`) take bodies up to `ai.attachments.maxRequestMB` (25 MiB by default) instead. If `Content-Length` exceeds the limit, it rejects the request immediately. Without that header, it rejects the request on the read that exceeds the limit. | `services/ai-service/main.py:167-174`, `services/ai-service/app/request_body_limit.py:17-63`, `services/ai-service/app/config.py:58`, `services/ai-service/app/services/ai/attachments.py:25` |
| Body through the gateway | The gateway accepts 4 MiB on k8s-service routes and 1 MiB on ai-service, auth-service and session-service routes (`client_max_body_size`). With the dashboards module on, `/api/v1/dashboards` takes 1 MiB too. With `ai.attachments.enabled`, the two chat routes accept `ai.attachments.maxRequestMB` (25 MiB by default). Larger bodies get a JSON response with status 413. | `helm/kubeast/files/nginx.conf:104-105`, `:148-157`, `:158-159`, `helm/kubeast/templates/_helpers.tpl:1002-1031`, `helm/kubeast/files/modules/dashboards.yaml:13` |
| JSON body of a write route (`POST`, `PUT`, `PATCH`, `DELETE`) of auth-service, k8s-service, session-service and tool-server | One JSON value whose objects hold only the fields the route reads. A field whose content is free (a namespace's `labels`, a message's `tool_calls`, a tool call's `arguments`) takes any key. A field the route does not read is a 400 naming it (`unknown field "<name>"`), after the route's own words for a body it cannot read; a second value after the first is a 400 too. A route that reads no body refuses a JSON object naming a field and takes an empty body or `{}` | `services/pkg/jsonbody/jsonbody.go:45-74`, `:104-165`, `services/k8s-service-go/internal/routes/write_bodies.go`, `services/auth-service-go/cmd/server/routes.go:19-50` |
| A state-changing request signed in by cookie (any method but GET, HEAD and OPTIONS) | Carries `X-Requested-With: XMLHttpRequest`. A request with a Bearer token does not need it | `services/pkg/auth/jwt.go:466-487`, `:538` |
| `Origin` of a WebSocket (pod exec, node shell, watch) | The origin must match the request host or an origin explicitly listed in `ALLOWED_ORIGINS`. A `*` entry doesn't count. A request without `Origin` passes this check but still needs its token. | `services/k8s-service-go/internal/ws/origin.go:40-60` |
| Rate of sign-in, sign-up, OIDC sign-in and API key exchange at the gateway | 10 requests per second per client address, bursts of 20; past that, 429 | `helm/kubeast/files/nginx.conf:95`, `:557-559` |

## 2. Accounts and sign-in (auth-service)

| Input | Rule | Code |
| --- | --- | --- |
| Account address, for a new account (sign-up, an admin's create or bulk import, a first sign-in through OIDC) | For sign-up, create and bulk import, the address must contain `@`. New addresses can't contain a colon, whitespace or a control character because the cluster uses the address as the user name. Existing accounts keep their addresses. | `services/auth-service-go/internal/handler/account_name.go:22-33`, `auth_user.go:38-47`, `auth_admin_users.go:188-197`, `:316-323`, `oidc.go:586-588` |
| Password, wherever one is chosen (sign-up, an admin's create or bulk import, a change) | At least `auth.passwordMinLength` characters (default 12, never fewer than 8) and at most 128 (`PasswordMaxLength`). Not a common value or holding a common fragment such as `qwerty`, not holding a word of this product, not the address or the part before its `@`, and not on the built-in list of 20,000 common passwords. No rule on which kinds of characters it holds. The lists are in [Security and audit, Passwords](security-audit.md#passwords) | `services/auth-service-go/internal/security/password.go:46`, `:52-56`, `:62-63`, `:76`, `:140-178`, `services/auth-service-go/internal/config/config.go:484`, `helm/kubeast/values.yaml:74` |
| Password sign-in | An address is required. The service compares the password with the stored hash. An unknown address takes the same hashing work as an incorrect password. | `services/auth-service-go/internal/handler/auth_user.go:118-204` |
| OIDC callback | The signed sign-in cookie must still be valid and its `state` must match. The ID token's nonce must also match. Kubeast rejects sign-in if the provider reports `email_verified: false`. | `services/auth-service-go/internal/handler/oidc.go:431`, `:461`, `:475` |
| A person's name | The limit is 255 characters (`userNameMax`). An update doesn't revalidate a previously stored name. | `services/auth-service-go/internal/handler/names.go:12-32`, `auth_user.go:53`, `auth_admin_users.go:192`, `:312`, `:471` |

## 3. Roles, teams, API keys and access (auth-service)

| Input | Rule | Code |
| --- | --- | --- |
| Name of a role, a team or organization, a cluster | At most 100 characters (`nameMax`) | `services/auth-service-go/internal/handler/names.go:13`, `services/auth-service-go/internal/handler/role.go:315`, `auth_admin_orgs.go:54`, `clusters.go:171`, `:358` |
| A role's permissions | Kubeast must recognize every permission, and the person creating the role must hold each one. Otherwise the request returns 403. | `services/auth-service-go/internal/handler/role.go:319`, `:324` |
| API key name | Required after trimming, at most 64 characters (`apiKeyNameMax`) | `services/auth-service-go/internal/handler/api_keys.go:52`, `:119-123` |
| API key `expires_in_days` | From 1 to `auth.apiKeys.maxDays` (default 90) | `services/auth-service-go/internal/handler/api_keys.go:125-128`, `services/auth-service-go/internal/config/config.go:433`, `helm/kubeast/values.yaml:282` |
| API key `role_ceiling` | `Read`, `Write` or `Admin`, in any case; none is `Read` | `services/auth-service-go/internal/handler/api_keys.go:62`, `:129-137` |
| API key `cluster_ids` | Each is a cluster the person reaches; blanks and repeats are dropped | `services/auth-service-go/internal/handler/api_keys.go:147-169` |
| Access request | `cluster_id` and `role` required; the role is one the chart lists as requestable (`auth.accessRequests.roles`); `duration_minutes` from 1 to `auth.accessRequests.maxHours` × 60; a reason, at most 500 characters after trimming (`accessRequestReasonMax`) | `services/auth-service-go/internal/handler/access_requests_policy.go:29`, `:36-61`, `names.go:25-32`, `helm/kubeast/values.yaml:264-267` |
| Access request approval or rejection note | At most 500 characters after trimming (`accessRequestReasonMax`) | `services/auth-service-go/internal/handler/access_requests.go:360-364` |
| Namespaces of a grant or an access request | Each trimmed and a DNS label: lowercase letters, digits and `-`, not at either end, 1 to 63 characters. Repeats dropped, at most 50 (`maxGrantNamespaces`) | `services/auth-service-go/internal/handler/permission_ceiling.go:115-158` |
| Access review sign-off note | At most 2000 characters after trimming (`reviewNoteMax`) | `services/auth-service-go/internal/handler/access_review.go:33`, `:253-256` |

## 4. Clusters (auth-service, k8s-service)

| Input | Rule | Code |
| --- | --- | --- |
| `display_name` | Required, at most 100 characters, and it must hold a letter or digit: the cluster's ID is made from it (lowercase, every run of other characters one `-`) | `services/auth-service-go/internal/handler/clusters.go:167-177`, `services/pkg/cluster/postgres.go:1149-1165` |
| `mode` | `external` or `self` | `services/auth-service-go/internal/handler/clusters.go:214-258` |
| `kubeconfig` | YAML with `clusters` and `users`, read by client-go. Refused: `insecure-skip-tls-verify`, `proxy-url`, file references (`certificate-authority`, `client-certificate`, `client-key`, `tokenFile` — the inline `*-data` fields are the form to use), an `exec` command whose base name is not in `multicluster.execCommands` (default `aws-iam-authenticator`; an empty list allows none), and `exec` environment variables `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` or `AWS_SESSION_TOKEN`. Checked when the cluster is registered, when it is tested and when k8s-service loads it | `services/auth-service-go/internal/handler/clusters.go:220`, `:887-899`, `cluster_probe.go:24-27`, `services/pkg/cluster/exec.go:34-80`, `services/k8s-service-go/internal/k8s/client.go:380`, `:609`, `internal/k8s/probe.go:28`, `helm/kubeast/values.yaml:2783` |
| `api_server_url` | Empty, or an `http` or `https` URL with a host, or `host:port`; no user or password in it | `services/auth-service-go/internal/handler/clusters.go:129-145`, `:183`, `:363` |
| `prometheus_url`, `log_search_url` | An absolute `http` or `https` URL, no user or password (they go in `prometheus_auth` and `log_search_auth`), no query string or fragment. Never a cloud metadata or link-local address. With `features.clusterStoreAllowedHosts` set, only a host on it; with it empty, not `localhost` or the service's own machine. The address a name resolves to is checked again when k8s-service connects. While credentials are stored, an address at another scheme, host or port is refused unless the request names the credentials again or `{"type":"none"}`; the same holds for `trace_store_url` | `services/auth-service-go/internal/handler/clusters_prometheus.go:124-147`, `clusters.go:473`, `:494`, `services/pkg/storeurl/storeurl.go:209-241`, `:248` |
| `prometheus_service` | Empty, or `namespace/service:port` with an optional path the API sits under (`monitoring/vmselect-main:8481/select/0/prometheus`): both names lowercase letters, digits and `-`, a letter or digit at both ends, at most 63 characters; the port from 1 to 65535; the path at most 200 characters of letters, digits and `. _ ~ -` between `/`s, with no `.` or `..` segment. The Service is read through the cluster's API server; with a `prometheus_url` set too, the URL is read instead | `services/auth-service-go/internal/handler/clusters.go:487-492`, `services/pkg/cluster/prometheus_service.go:10`, `:17-19`, `:49-64` |
| `log_search_service` | Empty, or the same form, with `https:` before the service name to have the API server reach the Service over TLS (`loki/https:loki-gateway:443`). A request that names it with a `log_search_url`, or with a `log_search_auth` other than `none`, is refused: the API server sends no `Authorization` header on | `services/auth-service-go/internal/handler/clusters_prometheus.go:149-178`, `clusters.go:468`, `services/pkg/cluster/prometheus_service.go:35-47` |
| `log_search_tenant` | 1 to 150 of letters, digits and `! - _ . * ' ( )`; not `.` or `..` | `services/auth-service-go/internal/handler/clusters_prometheus.go:24`, `:196-215`, `clusters.go:479` |
| `prometheus_tenant` | A tenant as `log_search_tenant` takes, or several of them joined by `\|` (Grafana Mimir reads them together when its tenant federation is on); needs the cluster's own `prometheus_url` | `services/auth-service-go/internal/handler/clusters_prometheus.go:24`, `:218-227`, `clusters.go:504` |
| `prometheus_cluster_label`, `log_search_cluster_label` | 1 to 128 of letters, digits and `_ . : / -` (the value is written into a query) | `services/auth-service-go/internal/handler/clusters_prometheus.go:20`, `clusters.go:483`, `:499` |
| Store (`POST /api/v1/clusters/{id}/stores`) `signal`, `name`, `kind` | `signal` is `logs`, `traces`, `metrics` or `profiles`. `name` is 1 to 32 of lowercase letters, digits and `-`, starting and ending with a letter or digit, with no `--`, and not `install`; it is never changed. `kind` is `loki` or `victorialogs` for logs, `tempo`, `jaeger` or `victoriatraces` for traces, `prometheus` for metrics, `pyroscope` or `parca` for profiles; a `parca` store takes no `tenant`. At most 5 stores a signal. | `services/auth-service-go/internal/handler/clusters_stores.go`, `services/pkg/cluster/stores.go` |
| Store `url`, `service`, `tenant`, `cluster_value`, `auth` | Exactly one of `url` and `service`, with no kind prefix (the kind is its own field); the address, Service, tenant and cluster value rules are those of `log_search_url`, `log_search_service`, `log_search_tenant` and `log_search_cluster_label` (a trace store's tenant by its kind, its `cluster_value` required). A Service takes no `auth`; a metrics Service takes no `tenant` or `cluster_value` either (nor do `prometheus_tenant` and `prometheus_cluster_label` beside a `prometheus_service` with no URL). A new `url` at another scheme, host or port asks for `auth` again while one is stored | `services/auth-service-go/internal/handler/clusters_stores.go` |
| Store `scrape_interval` | Metrics stores only: a whole number with `s`, `m` or `h`, at most `1h`; empty clears it | `services/pkg/cluster/scrape_interval.go`, `services/auth-service-go/internal/handler/clusters_stores.go` |
| Cluster Hygiene sign-off note | At most 2000 characters after trimming (`hygieneNoteMax`) | `services/k8s-service-go/internal/handler/hygiene.go:47`, `:208-209` |
| Command-line registration with a one-time code (`auth.clusterRegisterCodes.enabled`) | A kubeconfig a tool hands over is at most 768 KiB (413). One code takes at most 3 (410 after that). Requests with a header in the shape of a code are held to 30 a minute for a source address on each pod (429) | `services/auth-service-go/internal/handler/cluster_register_codes.go:47`, `:434-435`, `services/auth-service-go/internal/registercode/code.go:40`, `services/auth-service-go/internal/registercode/limiter.go:20`, `services/auth-service-go/internal/handler/cluster_register_codes.go:242-245`, `:425-426` |

## 5. Kubernetes objects (k8s-service)

| Input | Rule | Code |
| --- | --- | --- |
| Object name, namespace and resource in a route | Passed to client-go, which refuses one that is not a safe path segment (`.`, `..`, or holding `/` or `%`) before any request; the API server then holds the name to Kubernetes' own rules | client-go v0.37.2 `rest/request.go` (`Name`, `Namespace`, `Resource`, `IsValidPathSegmentName`) |
| `label_selector` of the pod list | Parsed as a Kubernetes label selector | `services/k8s-service-go/internal/handler/pods.go:87-91` |
| `group_top` of the pod list | From 0 to 1000 | `services/k8s-service-go/internal/handler/pods.go:83-86`, `internal/k8s/pods_page.go:100` |
| `key` and `q` of the pod label list | `key` is a label name as Kubernetes takes it; `q` is any text, matched without regard to case | `services/k8s-service-go/internal/handler/pods.go:197-220` |
| YAML to apply or create | Read as Kubernetes objects; each needs the edit or create permission of its kind in that cluster, and the API server checks the object | `services/k8s-service-go/internal/handler/resources.go:169-188`, `:228` |
| A log file in a container | Absolute, already clean (no `.` or `..` segment), no control character, and matching a pattern of `features.logFiles.paths`; `*` never crosses a `/`. The patterns themselves are absolute and clean, with `*` and `?` in the file name only and no `[`, `]` or `\` | `services/k8s-service-go/internal/logfiles/paths.go:39-57`, `:80-90`, `internal/handler/logfiles.go:184` |
| Shared live lists' off list (`PUT /api/v1/sharedwatch/off`) | Only a global admin can change this list. Other callers get 403. Supply a `reason` of at most 500 characters after trimming (`sharedSwitchReasonMax`). The allowed `off.groups` are `nodes`, `clusterScoped` and `namespaced`. Each entry in `off.kinds` must belong to a shared group. An invalid group or kind returns 400. The request body limit is 64 KiB | `services/k8s-service-go/internal/handler/shared_watch.go:48-70`, `internal/sharedwatch/switch.go:125-137` |
| `replicas` of a workload's Scale (`PATCH …/{deployments\|statefulsets}/{name}/scale`) | A whole number from 0 to 2147483647. A DaemonSet has no Scale route (404). Restart, Scale and Set image each need `resource.<kind>.edit` of the workload's kind (403), and their body is at most 64 KiB (413) | `services/k8s-service-go/internal/handler/workload_actions.go:27`, `:36-41`, `:64-72`, `:121`, `internal/routes/workloads.go:21`, `:34` |
| `image` of a workload's Set image (`PATCH …/{deployments\|statefulsets\|daemonsets}/{name}/image`) | Required, at most 1024 bytes (`imageMaxLen`), with no whitespace or control character. The API server then checks the reference | `services/k8s-service-go/internal/handler/workload_actions.go:30`, `:165`, `:187` |
| `container` of a workload's Set image | Required. It names a container or an init container of the workload's pod template, as `kubectl set image` reads it | `services/k8s-service-go/internal/handler/workload_actions.go:162-163`, `internal/k8s/workloads_actions.go:102-115` |

## 6. AI (ai-service, session-service, tool-server)

| Input | Rule | Code |
| --- | --- | --- |
| Chat message | In the JSON body, not blank (422). No length rule besides the body cap | `services/ai-service/app/api.py:317-319` |
| Chat session title | At most 100 characters; empty is `New Chat` | `services/session-service-go/internal/handler/session.go:28`, `:162-169`, `:317-319` |
| Alerts inbox marks | `assignee` is `me` or empty; `note` at most 2000 characters (422) | `services/ai-service/app/api_alert_inbox.py:33`, `:224-225` |
| Alerts inbox incidents | `cluster` 1 to 128 characters, `state` `open` or `resolved`; `op` is `accept`, `reject` or `remove`, `into` 1 to 128 characters (422) | `services/ai-service/app/api_alert_inbox.py` |
| Alerts inbox list | `cluster` 1 to 128 characters, `status` at most 16, `severity` at most 50, `q` at most 200 (422) | `services/ai-service/app/api_alert_inbox.py:173-182` |
| Model configuration | `name` and `model` not empty. `api_key_env` is `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN` (provider `claude-code` only) or a name starting with `KUBEAST_AI_KEY_` made of capitals, digits and `_`. `base_url` is `http` or `https` with a host and no user or password, never a cloud metadata address, and every address its host resolves to is public unless the host is in `ai.baseUrlAllowedHosts`; the addresses are checked again on each connection. `extra_headers` carry no authentication header. The provider is a known one or has a `base_url`; Azure OpenAI takes its v1 endpoint only; `claude-code` takes no `base_url`. An update that changes the provider, or the scheme, host or port of `base_url`, while extra headers are stored sends their values again (not `***`) or `{}` | `services/ai-service/app/models/model_config.py:51-53`, `app/services/model_config_policy.py:132-141`, `:162-173`, `:185-207`, `:276-304`, `:327-341`, `app/api.py:945-975` |
| Model use | `config_id` an integer from 1 to 2147483647, or null | `services/ai-service/app/api_model_uses.py:24` |
| Tool call | The tool exists (404 otherwise) and names a `cluster`. Each argument is checked by section 7 before any permission is looked at | `services/tool-server/server.go:98-125` |
| Write tool approval | A write tool runs only with an approval token signed for that approval, user, cluster, tool and the SHA-256 of its arguments, valid for 120 seconds (403 otherwise). Only the person who asked decides, and only an approval still pending (409 otherwise) | `services/tool-server/authz.go:48-69`, `services/ai-service/app/services/approval_token.py:35-43`, `app/api.py:413-423`, `:577` |

## 7. Tool arguments (tool-server)

The model supplies the tool arguments. For arguments that can appear on kubectl's command line, Kubeast checks the format Kubernetes expects so kubectl won't interpret them as flags. Other checked arguments must be printable text of bounded length. The cluster handles manifests, patches and commands after `--` that kubectl reads from standard input or as a flag value. Arguments absent from the table have no check here.

| Argument | Accepted | Longest (bytes) | Code |
| --- | --- | --- | --- |
| `resource_type`, `kinds` (each) | A resource type, `type.group` or `type.version.group`, or several separated by commas; letters in any case, digits, `-` and `.` | 1012 | `services/tool-server/argcheck.go:43-44`, `:613-618` |
| `resource_name`, `pod_name`, `service_name`, `service`, `name`, `pod`, `workload_name`, `release`, `project`, `node`, `review_id` | An object name: not `.` or `..`, not starting with `-`, and no `/`, `%`, space, tab or other control character | 253 | `services/tool-server/argcheck.go:623-629` |
| `namespace`, `container`, `destination_namespace` | A DNS-1123 label: lowercase letters, digits and `-`, a letter or digit at both ends | 63 | `services/tool-server/argcheck.go:631-636` |
| `labels` (keys), `annotations` (keys), `keys` (each) | A qualified name: an optional DNS subdomain prefix of at most 253 bytes and a `/`, then letters, digits, `-`, `_` and `.`, a letter or digit at both ends | 63 | `services/tool-server/argcheck.go:224-248`, `:638-651` |
| `labels` (values) | Empty, or the name part of a qualified name | 63 | `services/tool-server/argcheck.go:229-233`, `:653-658` |
| `alert_labels` (keys) | A letter or `_`, then letters, digits and `_` | 128 | `services/tool-server/argcheck.go:236-239`, `:472` |
| `alert_labels` (values) | One printable line | 200 | `services/tool-server/argcheck.go:240-242` |
| `output` | `json`, `yaml`, `wide`, `name`, or one line after `jsonpath=`, `jsonpath-as-json=`, `custom-columns=` or `go-template=`; the forms that read a file are refused | — | `services/tool-server/argcheck.go:66-69`, `:660-670` |
| `action` | One of `restart`, `undo`, `pause`, `resume`, `status`, `history` | — | `services/tool-server/argcheck.go:64`, `:672-677` |
| `patch_type` | One of `json`, `merge`, `strategic` | — | `services/tool-server/argcheck.go:65`, `:679-684` |
| `timeout` | Digits followed by `ms`, `s`, `m` or `h` | — | `services/tool-server/argcheck.go:45`, `:686-691` |
| `since` | A relative duration of digits and `s`, `m` or `h` (`5s`, `1h30m`), from 1 second to 7 days | 20 | `services/tool-server/argcheck.go:47`, `:257-266` |
| `field_selector` | Comma-separated `field=value`, `field==value` or `field!=value`; the field a dotted path of names, the value without spaces or commas and at most 253 bytes. For `k8s_get_events` the fields are those the events API selects on | 512 | `services/tool-server/argcheck.go:364-393`, `:58-62`, `:694-705`, `handlers_read.go:321` |
| `kind`, `workload_kind` | A letter, then letters and digits | 63 | `services/tool-server/argcheck.go:51`, `:395-400` |
| `query` | A name fragment, or `key=value` for a label; letters, digits and `. _ / -`; at least 2 bytes | 126 | `services/tool-server/argcheck.go:55`, `:402-407` |
| `resource` | A resource type with an optional dotted field path | 253 | `services/tool-server/argcheck.go:49`, `:409-414` |
| `api_version` | `v1`, or `group/v1`, with an optional `alpha` or `beta` and a number after the version | 253 | `services/tool-server/argcheck.go:50`, `:416-421` |
| `grep` | Printable text | 200 | `services/tool-server/argcheck.go:425-430` |
| `promql`, `selector` | Printable text | 2000 | `services/tool-server/argcheck.go:432-437` |
| `text`, `search` | Printable text | 500 | `services/tool-server/argcheck.go:483-488` |
| `severity` | One of `critical`, `warning`, `info`, in any case | — | `services/tool-server/argcheck.go:490-496` |
| `what` | One of `list`, `get`, `values`, `manifest`, `notes`, `hooks`, `history`, `resources`, `images`, `diff`, `revision` | — | `services/tool-server/argcheck.go:104` |
| `view` | `summary` or `results`. For the timeline tool also `events` and `changes`, while k8s-service serves that view | — | `services/tool-server/argcheck.go:105`, `:189-200` |
| `section` | One of `manifest`, `values`, `notes`, `hooks` | — | `services/tool-server/argcheck.go:106` |
| `aggregate` | One of `namespace`, `controller` | — | `services/tool-server/argcheck.go:107` |
| `window` | One of `1h`, `6h`, `12h`, `24h`, `48h`, `7d`, `14d`, `30d` | — | `services/tool-server/argcheck.go:108` |
| `status`, `verb` | A lowercase word: a lowercase letter, then lowercase letters, digits and `-` | 63 | `services/tool-server/argcheck.go:526-531` |
| `policy` | Letters, digits and `. _ / -`, a letter or digit at both ends | 253 | `services/tool-server/argcheck.go:540-545` |
| `results`, `severities` | Lowercase words separated by commas | 200 | `services/tool-server/argcheck.go:533-538` |
| `check` | Lowercase words joined by dots, such as `upgrade.removed-api.helm` | 63 | `services/tool-server/argcheck.go:519-524` |
| `group` | An API group: lowercase letters, digits, `-` and `.`, a letter or digit at both ends | 253 | `services/tool-server/argcheck.go:547-552` |
| `jq` | Printable text; line breaks and tabs are allowed | 1000 | `services/tool-server/argcheck.go:563-568` |
| `columns` | `HEADER:.path` pairs separated by commas | 1000 | `services/tool-server/argcheck.go:557`, `:570-575` |
| `sort_by`, `group_by` | A field path starting with `.`, such as `.status.phase` | 200 | `services/tool-server/argcheck.go:558`, `:577-582` |
| `label_selector` | Printable text, not starting with `-` | 500 | `services/tool-server/argcheck.go:586-591` |
| `audit_action` | A lowercase letter, then lowercase letters, digits and `_ . * -` | 80 | `services/tool-server/argcheck.go:269`, `:316-321` |
| `actor_email`, `target_id`, `pattern`, `rule`, `job`, `alertname` | One printable line | 200 | `services/tool-server/argcheck.go:324-336` |
| `cluster_id` | One printable line | 128 | `services/tool-server/argcheck.go:324-336` |
| `alert_severity` | One printable line | 50 | `services/tool-server/argcheck.go:324-336` |
| `policy_source` | One printable line | 253 | `services/tool-server/argcheck.go:324-336` |
| `result` | One of `success`, `failure`, `unknown` | — | `services/tool-server/argcheck.go:130` |
| `since_time` | A window of digits and `m`, `h` or `d` from 1 minute to 90 days, or an RFC 3339 time | 40 | `services/tool-server/argcheck.go:338-346`, `handlers_admin.go:42-61` |
| `until_time` | An RFC 3339 time | — | `services/tool-server/argcheck.go:270`, `:348-353` |
| `rank_by` | One of `memory`, `cpu`, `ephemeral_storage` | — | `services/tool-server/argcheck.go:134` |
| `source` | A service name such as `kubelet`, or an absolute file path; letters, digits and `_ . / -`, never `..` | 120 | `services/tool-server/argcheck.go:271`, `:357-362` |
| `review_section` | One of `summary`, `users`, `cluster_roles`, `api_keys`, `access_requests`, `roles`, `history` | — | `services/tool-server/argcheck.go:138` |
| `usage_group` | One of `user`, `model`, `cluster` | — | `services/tool-server/argcheck.go:140` |
| `investigation_id`, `recording_id`, `alert_id` | A letter or digit, then letters, digits and `. _ -` | 128 | `services/tool-server/argcheck.go:593-600` |
| `recording_kind` | One of `exec`, `node-shell` | — | `services/tool-server/argcheck.go:144` |
| `src`, `dst` | `<kind>/<namespace>/<name>` with the kind one of pod, deployment, statefulset, daemonset, replicaset, job, cronjob, service; or an IP address | — | `services/tool-server/argcheck.go:272`, `:276-281` |
| `port` | A number from 1 to 65535, or a port name (a DNS-1123 label) | 63 | `services/tool-server/argcheck.go:273`, `:283-294` |
| `protocol` | One of `TCP`, `UDP`, `SCTP`, in any case | — | `services/tool-server/argcheck.go:308-314` |
| `verdict` | One or more of `FORWARDED`, `DROPPED`, `ERROR`, `AUDIT`, `REDIRECTED`, `TRACED`, `TRANSLATED`, separated by commas, in any case | — | `services/tool-server/argcheck.go:297-306` |
| `metric` | One of `data_transferred`, `retransmissions`, `timeouts` | — | `services/tool-server/argcheck.go:153` |
| `destination` | One of `cluster`, `aws`, `external` | — | `services/tool-server/argcheck.go:154` |
| `label` | A Prometheus label name: a letter or `_`, then letters, digits and `_ . : -` | 128 | `services/tool-server/argcheck.go:474-481` |
| `rule_type` | One of `alert`, `record` | — | `services/tool-server/argcheck.go:159` |
| `health` | One of `up`, `down`, `unknown` | — | `services/tool-server/argcheck.go:160` |
| `logql` | Printable text | 4096 | `services/tool-server/argcheck.go:439-444` |
| `traceql` | Printable text | 4096 | `services/tool-server/argcheck.go:446-451` |
| `trace_id` | Hexadecimal digits | 32 | `services/tool-server/argcheck.go:454`, `:458-463` |
| `scope` | One of `resource`, `span`, `intrinsic`, `event`, `link`, `instrumentation` | — | `services/tool-server/argcheck.go:167` |
| `tag` | A letter or `_`, then letters, digits and `_ . : / -` | 200 | `services/tool-server/argcheck.go:455`, `:465-470` |
| `state` | One of `firing`, `silenced`, `inhibited`, `all` | — | `services/tool-server/argcheck.go:170` |
| `path` | An absolute path of printable text; k8s-service then holds it to the log file patterns (section 5) | 1024 | `services/tool-server/argcheck.go:602-607` |
| `event_type` | One of `Normal`, `Warning` | — | `services/tool-server/argcheck.go:179` |
| `sort` | One of `result`, `policy`, `namespace`, `name` | — | `services/tool-server/argcheck.go:182` |
| `dir` | One of `asc`, `desc` | — | `services/tool-server/argcheck.go:183` |

## 8. Dashboards (dashboards-service)

The dashboards module is off by default (`modules.dashboards.enabled`). When it is on, dashboards-service checks every request itself; the gateway only passes `/api/v1/dashboards` on. An unknown field or a second JSON value in a body is a 400, and so is a field in the body of a delete; the `grafana` object inside an import is the exception, kept as sent and not checked for unknown fields. [Dashboards](dashboards.md#limits) lists the same limits with the other ones of the module.

| Input | Rule | Code |
| --- | --- | --- |
| Request body, an import's included (`MaxImportBytes`) | At most 1,048,576 bytes (1 MiB), at the route and again on the import and preview routes. A larger body is a 413 (the answer names the limit; an import's audit row keeps `limit_bytes`). | `services/dashboards-service-go/internal/api/transfer.go:24`, `services/pkg/limits/body.go:19` |
| A dashboard a person or the AI writes (`MaxSpecBytes`) | At most 1,046,528 bytes as JSON (1 MiB less 2 KiB), for a create, an update and the document a JSON Patch makes. A larger one is a 413. | `services/dashboards-service-go/internal/model/size.go:22` |
| A stored dashboard (`MaxStoredBytes`) | An import and its preview answer 413 when the dashboard, with its imported source and written-out library panels and as a save sends it back (with its id and version and the longest name the import can give it), is past 1,046,528 bytes (`MaxSpecBytes`), since nothing could save such a dashboard again. What a restore stores again may be up to 4,194,304 bytes (4 MiB) as JSON; a larger one is a 413. | `services/dashboards-service-go/internal/model/size.go:16`, `services/dashboards-service-go/internal/api/transfer.go:348` |
| A JSON Patch (`MaxOperations`) | At most 100 operations | `services/dashboards-service-go/internal/jsonpatch/jsonpatch.go:20` |
| Title (`maxTitle`) | At most 100 characters | `services/dashboards-service-go/internal/api/api.go:69` |
| Folder (`maxFolder`) | At most 100 characters | `services/dashboards-service-go/internal/api/api.go:70` |
| A version's note (`maxMessage`) | At most 255 characters | `services/dashboards-service-go/internal/api/api.go:71` |
| How deep the document nests (`MaxJSONDepth`) | At most 64 levels of objects and arrays inside one another, the document's own object the first. This covers the values kept as they came: a panel's options, an `ext`, a variable's `current` and the source's raw document. A deeper one is a 400 at `document`. | `services/dashboards-service-go/internal/model/validate.go:246` |
| Text with U+0000, a link that is not http, https or a path | A 400 at the path of the text | `services/dashboards-service-go/internal/model/validate.go` |

`TestInputRulesPageHoldsTheDashboardsLimits` (dashboards-service) fails when a number in this section and its constant differ.
