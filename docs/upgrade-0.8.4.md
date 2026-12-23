**English** | [한국어](ko/upgrade-0.8.4.md)

# Upgrading from 0.8.3 to 0.8.4

**Changes you must act on: none in the chart's values, but the AI's behavior changes by itself.** Many `ai.*` values are on by default (the list in [1.16](#116-ai-values-on-by-default)), so values kept from 0.8.3 turn the AI's cause mode, its fuller tool answers and its extra reads on; to keep 0.8.3's AI, set every value of that list to `false`. The first rows of the shared live lists are new and off by default, so the live lists open as in 0.8.3; [2](#2-turning-the-first-rows-on) says how to turn them on and what they change. Check your custom roles: as soon as the pods run 0.8.4, a role that holds the role editor's Restart key restarts Deployments, StatefulSets and DaemonSets without `resource.<kind>.edit` ([1.1](#11-the-restart-key)). On a Claude subscription, a model setting that holds an answer length now limits each Claude Code run to it ([1.2](#12-claude-subscription-runs)). The bundled PostgreSQL restarts once for its fixed image; if your nodes pull through an image mirror or an allow list, add `postgres:18.7-alpine3.24` there before you upgrade ([1.6](#16-the-bundled-postgresql-image)). A script that calls Kubeast's API and sends a field a write route does not read now gets 400 naming that field: send only the fields the API documents ([1.7](#17-fields-a-write-request-does-not-read)). An audit sink's webhook no longer follows a redirect: set the address it redirects to ([1.19](#119-an-audit-sinks-webhook-that-redirects)). With `secrets.existingSecret`, check that the Secret holds the keys each service now reads by name, and that every model key, `KUBEAST_AI_KEY_*` included, is in `ai.apiKeysSecret` (the main Secret's `KUBEAST_AI_KEY_*` is no longer in ai-service's environment): a key not read is no longer in that service's environment ([1.10](#110-what-each-service-reads-from-the-main-secret)).

This page is for an install of 0.8.3: what changes by itself, which values are new, how to turn the first rows on and off, what happens while the pods roll, and how to go back.
The upgrade command is the one in [Getting started](getting-started.md#upgrade), with this release's `--version`.

The commands below use the release name `kubeast` in the namespace `kubeast`; put yours in their place.

## In short

- `nodeShell.images` left empty (`[]`, null or an empty string) now allows no image, so every node shell is refused until it lists one: an install that left it empty sets it after the upgrade.
- `features.sharedWatch.firstRows` and `features.sharedWatch.firstRowsCheck` are new and off, also with values kept from 0.8.3 (`--reset-then-reuse-values`). Off, the chart renders what 0.8.3 rendered for them: k8s-service gains no variable, `GET /api/v1/cluster/features` has no `sharedWatch` key, and every frame of the live lists is the bytes it was ([1](#1-what-changes-by-itself)).
- k8s-service's `/metrics` has two new counter families, at 0 while the first rows are off: `kubeast_shared_first_rows_total` and `kubeast_shared_first_rows_check_total` ([Metrics](metrics.md)). A counter, `kubeast_k8s_access_answers_dropped_total`, and a gauge, `kubeast_grant_watch_up`, are new too ([1.8](#18-access-answers-dropped-on-an-rbac-change)).
- The off list of `PUT /api/v1/sharedwatch/off` takes `firstRows` and `checkFirstRows` ([Operations](operations.md)).
- The database schema goes from 37 to 43: migration `00038_cluster_trace_store.sql` adds five empty columns to `clusters`, and the trace store of a cluster can then be chosen in Admin → Clusters → Edit ([1.14](#114-a-trace-store-for-each-cluster)). Migrations 39 to 43 only add empty tables and columns (`ai_answer_feedback`, `alert_incidents` with two columns of `alert_inbox`, `model_fallbacks` with `model_configs.context_tokens`, four `oauth_*` tables, and `auth_user_teams` with `organizations.external_id` for [teams from groups](oidc.md#teams-from-groups), which is off by default); no row is written until a feature that uses them is used. Two of them are used without a switch: `ai_answer_feedback` gets a row when a signed-in person rates an answer, and `model_fallbacks` is read each time a saved model setting is chosen ([1.17](#117-what-works-without-a-switch)).
- `images.gateway` is `nginx/nginx-unprivileged:1.31.11-alpine3.24` (nginx 1.31.11, from 1.31.10), so the gateway pods roll during the upgrade. If your nodes use an image mirror or an allow list, add that image before you upgrade; otherwise the new gateway pods cannot start. A set `images.gateway` keeps its image.
- `images.postgres` is `postgres:18.7-alpine3.24`, so the bundled PostgreSQL pod restarts once during the upgrade ([1.6](#16-the-bundled-postgresql-image)).
- The default install now watches each cluster's RBAC objects, and a binding or role an administrator removes stops what it covered at once instead of after up to a minute ([1.8](#18-access-answers-dropped-on-an-rbac-change)).
- The target clusters need nothing new beyond the v0.7.4 RBAC file; a cluster given an older one needs it applied again, and until then answers end by their time ([Target cluster requirements](cluster-requirements.md)).
- **If you leave the 0.8.3 values as they are, the AI features turn on.** `ai.causeMode` and the other `ai.*` values of the list in [1.16](#116-ai-values-on-by-default) are on by default in 0.8.4, also with values kept from 0.8.3 (`--reset-then-reuse-values`), so a why question in AI Chat and every alert investigation read more and use more tokens; set every value of that list to `false` to keep what 0.8.3 did.
- `ai.causeCounterCheck` and `ai.causeBriefPath` are new alpha values, only effective with `ai.causeMode` on; `ai.causeBriefPath` is on by default and `ai.causeCounterCheck` is off ([1.11](#111-two-new-ai-values), [1.16](#116-ai-values-on-by-default)).
- `ai.causePathObjects`, `ai.causeReadScope` and `features.traceStore.backend: jaeger` are new alpha values, all off by default; nothing has to be done when you upgrade ([1.12](#112-three-new-switches-off)).
- `features.prometheus.namespaceScopedReads`, `features.timelineDiff.enabled`, `features.networkPath.enabled`, `features.issuesWider` and `features.hygiene.reliabilityChecks` are new and off by default; nothing has to be done when you upgrade ([Configuration](configuration.md)).
- `mcp.oauth.enabled` and `mcp.oauth.issuer` are new and off by default (`false` and empty), also with values kept from 0.8.3. Off, the chart renders what 0.8.3 rendered for them: no route, metadata or screen, and nothing has to be done when you upgrade.
- `auth.oidc.teamSync.enabled` (with `prefix`, `mapping` and `maxGroups`) is new and off by default, also with values kept from 0.8.3. Off, the chart renders no team variable and the Teams screen lists what 0.8.3 listed, and nothing has to be done when you upgrade.
- The role editor's Restart key (`resource.workload.restart`) now opens a workload's restart, on its button and through the AI ([1.1](#11-the-restart-key)).
- On a Claude subscription: a model setting's answer length is used, an answer cut at its length reads as one answer, a failed run counts its tokens, and Claude Code keeps no session transcript on the pod's disk ([1.2](#12-claude-subscription-runs)).
- A live list's socket that carries nothing is let go after 30 s instead of 60 s, and one that has not opened after 20 s; while the pods roll, a console and a k8s-service of different releases keep the 60 s ([1.3](#13-live-list-sockets), [3](#3-while-the-pods-roll)).
- A write request whose JSON body names a field the route does not read is refused with 400 naming the field, where it ran without that field ([1.7](#17-fields-a-write-request-does-not-read)).
- An audit sink's webhook no longer follows a redirect: a sink whose address answers with one needs the address it redirects to ([1.19](#119-an-audit-sinks-webhook-that-redirects)).
- ai-service, auth-service, session-service, tool-server, the ModelConfig controller and the migration Job read only the keys they use from the main Secret, by name, where they took it whole; ai-service reads the model keys from `ai.apiKeysSecret` alone when it is set ([1.10](#110-what-each-service-reads-from-the-main-secret)).
- The AI no longer reads the text a model was asked or answered in a trace span (GenAI prompts, answers, messages, tool arguments and results): the trace tools show `[redacted: gen_ai content]` there. Always on, with no value; a trace without such attributes is answered as in 0.8.3 ([1.15](#115-genai-content-in-the-ais-trace-answers)).

## 1. What changes by itself

With the first rows off, the default, a list screen reads its list and reads it again after a RESYNC, as in 0.8.3. What follows changes without a new value, once the pods run 0.8.4.

### 1.1 The Restart key

- The role editor's Restart key (`resource.workload.restart`) opens the restart of a Deployment, StatefulSet or DaemonSet in the cluster it is held for, as `resource.<kind>.edit` does: Restart in the row menu and drawer header, `POST …/{kind}/{name}/restart`, and the AI's `k8s_rollout` with restart. In 0.8.3 the key was in the role editor and opened nothing.
- It opens nothing else. Scale, Set image and the AI's pause, resume and undo ask what they asked.
- Write and Admin restart as before, and Read holds neither. A custom role that holds the key without the kind's edit gets Restart after the upgrade. Take the key out of a role that should not restart.
- The drawer still shows Restart only where the cluster lets the person patch the object. The restart still goes to the cluster as the person, with its `k8s.<kind>.restart` audit row, and Argo CD's guard asks the key as it asks the edit.
- A refusal names both: `requires resource.deployment.edit permission in cluster "c", or resource.workload.restart` on the route, and `needs the permission resource.deployment.edit or resource.workload.restart` through the AI. A script that reads the refusal's text sees these words.

### 1.2 Claude subscription runs

- **Answer length**: a model setting whose options hold an answer length (`max_tokens`, Admin → AI Models "Answer length", a `ModelConfig`'s `spec.maxTokens`) limits the output of each Claude Code run of that setting and of its Test (`CLAUDE_CODE_MAX_OUTPUT_TOKENS`). Claude Code lowers a number above the model's own cap to that cap. In 0.8.3 the field was off for a subscription and a value the options held was not used. Clear it to keep Claude Code's own length: with a small limit, Claude Code 2.1.330, which the image runs, can compact a conversation or say "Prompt is too long" after a response cut before it wrote any text ([Features](features.md)).
- **A cut answer**: Claude Code goes on with an answer cut at its length itself, up to 3 times. Kubeast now shows, saves and checks the parts as one answer, where each part started a new paragraph and the cause question mode's checks, `ai.causeNaming`, the answer kept for the cause conclusion and an alert investigation's report read the last part alone. An answer still cut after that stands as written with the finish reason `length`, as with an API key, and an alert investigation's report is marked as cut. In 0.8.3 it was a failed answer showing `API Error: Claude's response exceeded the … output token maximum`.
- **Tokens of a failed run**: a Claude Code run that fails (an error result, a run that stops or runs out of time) counts what its model responses had used, so AI Usage and the chat token budgets count it. In 0.8.3 a failed run counted none. A run's tokens are still not known when Claude Code was busy, when the client leaves or when an investigation's own time ends during the run.
- **Session file**: each run is started with `--no-session-persistence`, so Claude Code writes no session transcript (the prompt with a question's files and images, the tool results) into the run's temporary directory on ai-service's `/tmp` volume. In 0.8.3 it wrote one for each run, deleted with the directory when the run ended. The console shows nothing new. Claude Code 2.1.330 in this release's `-claude-code` image takes the flag. If you run ai-service from an image of your own (`images.aiService`, `ai.providers.claudeCode.imageTagSuffix`), check that its `claude --help` lists `--no-session-persistence` before you upgrade.
- **A question that did not reach Claude Code**: a question with images whose one line the SDK could not write to Claude Code fails saying `the question (N MiB written as one line) did not reach Claude Code`, where it said only `Claude Code ended without a result`. A run that ends without a result also gives the last lines Claude Code wrote to stderr, masked.
- **Credentials in Claude Code's error text**: Claude Code's text in a run's error (its stderr lines, an error result) now always has its credentials masked, also with `ai.redaction.enabled: false`. Personal data such as email addresses is still masked only as the redaction settings say (`ai.redaction.pii`).
- **`ai.debugDump`**: with it on, AI Chat's tool calls on a subscription are logged with their arguments, masked, as with an API key, so the log has more lines.
- **Cause conclusion**: with `ai.causeMode`, Admin → AI Models "Which model answers" also takes a Claude subscription setting for the cause conclusion, which 0.8.3 refused with 400. Nothing changes until you choose one.
- **The run after a note**: with `ai.causeMode`, a subscription's run after a note in AI Chat starts its text on a new paragraph, and in AI Chat and an alert investigation it is told the language to answer in (the question's in AI Chat, the report's from the settings in an alert investigation), so a Korean answer no longer gets a sentence in another language. The API-key loop is as it was.

### 1.3 Live list sockets

- k8s-service sends a live list socket that asks for them (the console asks, with `alive=1`) an ALIVE frame first and then one every 10 s, where it sent one with each 25 s ping. The frame names that beat: `{"type":"ALIVE","path":"","query":"","everyMs":10000}`. A socket that does not ask gets the frames it got before.
- The console lets a socket go and opens another when three beats pass with no frame (30 s), where it waited 60 s. It does the same when a socket has not opened within 20 s, whatever release its k8s-service runs, without an error on the page.
- For a k8s-service whose frame names no beat, or a beat outside 1 to 25 s, the console keeps the 60 s ([3](#3-while-the-pods-roll)).

### 1.4 Screens

- AI Chat: a question the server refused while you were in another conversation comes back in the input with its files when you open its conversation again, with a "Not sent" line giving the reason. A question refused in the open conversation gets its files back too, unless the input already holds other files, where 0.8.3 asked you to attach them again. The floating chat still asks you to attach them again.
- The floating chat: a question sent from a suggestion button that the server refused goes back to the input, unless something was typed there meanwhile.
- A long file name in a chat chip is cut in the middle, so its extension stays in view.
- The heading of a cause answer's ruled-out hypotheses shows in the console's language, whatever language the question was in.
- Cluster View's pod menu closes on a scroll of the page or of a box holding its pod card, not on any scroll.
- On Access review, a roles table wider than its box no longer widens the page.
- Helm values: without `resource.secret.reveal`, an Alertmanager configuration's credential fields read as `<REDACTED:alertmanager_secret>`. A save keeps each one left where it was shown. When a header's `secrets` list holds several and only one is replaced or removed, the save is refused, since the marks do not say which value is which: write every value of that list again.
- Account → Color mode has a fourth choice, High contrast: near-black text on white at 7:1. It is kept in the browser like the other modes and the system's contrast setting does not turn it on. A browser that chose High contrast shows the default colours after a rollback to 0.8.3.

### 1.5 Metrics and the off list

- `/metrics` of each k8s-service pod lists the two new families with every series at 0. A dashboard or an alert that counts a service's series sees them.
- An off list written by this release keeps the two new fields only when they are `true`, so a list that does not set them is the bytes 0.8.3 wrote.

### 1.6 The bundled PostgreSQL image

The chart now sets `images.postgres` to `postgres:18.7-alpine3.24`, a fixed PostgreSQL and Alpine version, as the [0.8.2 page](upgrade-0.8.2.md#17-the-bundled-postgresql-image) said the release after 0.8.2 would. 0.8.3 used `postgres:18-alpine`, a tag that moves to each new PostgreSQL 18 and Alpine build. The pod pulls its image only when the node has none of that name, so each node kept the build it pulled first.

- The tag changes, so the `postgres` pod restarts once during the upgrade. It is replaced, not rolled (`Recreate`): the old pod stops before the new one starts. Until the new pod is ready, requests that need the database fail, such as signing in and every action that writes an audit row, and Kubeast pods that start in that time wait for it.
- The data stays on its volume. A node that ran an older PostgreSQL 18 under `postgres:18-alpine` starts 18.7 on the same data directory, which every PostgreSQL 18 release reads; there is no dump and no migration.
- If your nodes use an image mirror or an allow list, add `postgres:18.7-alpine3.24` before you upgrade. Otherwise the new pod cannot start, and the database stays down until it can.
- If you set `images.postgres`, your installation keeps that image and the pod does not restart for this. With an external database (`postgresql.enabled: false`) there is no such pod.
- Docker Compose runs the same image. The first `docker compose up -d` of this release replaces the `postgres` container once, and the data stays on the `postgres_data` volume.

### 1.7 Fields a write request does not read

The write routes (`POST`, `PUT`, `PATCH`, `DELETE`) of auth-service, k8s-service, session-service and tool-server read a JSON body as one value that holds only the fields the route reads. Before, a field a route did not read was dropped and the request ran without it, so a misspelled field (`replica` for `replicas`) or a body sent to the wrong address ran as if that field were not there.

- A body that names a field the route does not read, at the top or in an object inside it, is refused with 400 and nothing runs. The answer names the field after the words the route already used for a body it could not read: `{"detail": "invalid request body: unknown field \"replica\""}` from k8s-service, `Invalid request body: unknown field "…"` from auth-service and session-service, `{"error": "invalid json: unknown field \"…\""}` from tool-server.
- A route that takes no body (a delete, a restart, a cordon, a sign-out) refuses a body that is a JSON object naming a field: `unknown field "…": this address takes no body`. An empty body and `{}` go on as before.
- A body that holds a second JSON value after the first is refused with 400 too (`the body holds more than one JSON value`).
- Fields whose content is free keep any key: a namespace's `labels`, a message's `tool_calls`, a tool call's `arguments`, and the YAML and Helm values texts.
- What to do: a script that calls these APIs sends only the fields the API documents. [Input rules](input-rules.md) lists what each route takes; drop the field a 400 names, or spell it as documented. The console, the AI tools, the MCP server and the scripts of this repository already send only those fields.

### 1.8 Access answers dropped on an RBAC change

- The default install changes: wherever requests go out as the person (`auth.impersonation.enabled`, the default), each k8s-service pod watches RoleBindings, ClusterRoleBindings, Roles and ClusterRoles of each cluster it keeps access answers about, as `kubeast:cache`, and stops after 10 minutes of no use. `kubeast:cluster-reader` has allowed these reads since v0.7.4, and the chart's RBAC does not change. A binding or role an administrator removes now stops what it covered for that person at once, on the Pods page, the node and namespace lists, the Dashboard counts and the shared reads alike, where 0.8.3 served them for up to a minute. A rule taken from a role is acted on at once for the first change and within a second for the ones after it, and a live list that a role change reaches is asked again by the next sweep (5 seconds). A role that only gains rules (a CRD installed into `view`, `edit` or `admin`) drops no allowed answer. A right given outside those objects (an authorization webhook, the Node authorizer) still counts for up to a minute.
- Memory: each pod holds the watched objects cut to subjects, the role named and rules, about 5 to 6 MiB for a cluster of 5 000 bindings and 2 000 roles, once for each cluster in use (an estimate; the install-sized figures of [Architecture](architecture.md) are measured without it).
- Check each registered cluster: `kubectl --context <cluster> auth can-i watch rolebindings -A --as=kubeast:cache --as-group=kubeast:viewer` must say `yes`, the same for `clusterrolebindings`, `roles` and `clusterroles`. A cluster given `impersonation-rbac.yaml` before v0.7.4, or installed with `auth.impersonation.clusterRoles: false`, answers `no`: apply the current file again (`scripts/render-target-rbac.sh`). Until then its answers end by their time as in 0.8.3, `kubeast_grant_watch_up{cluster}` stays 0 and k8s-service logs one line every 5 minutes.
- `kubeast_k8s_access_answers_dropped_total{reason}` and `kubeast_grant_watch_up{cluster}` are new ([Metrics](metrics.md)).

### 1.9 The instant Prometheus query answer

`GET /api/v1/cluster/prometheus/query` and the AI's `prometheus_query` without a range answer a scalar or string expression as a value, where they were an error, and a range-vector expression as `points` with a `null` value, where it was `0`. A script that reads this answer for such expressions reads `points` or `text` where it read `value`. Vector answers are the bytes they were.

### 1.10 What each service reads from the main Secret

In 0.8.3 ai-service, auth-service, session-service, tool-server, the ModelConfig controller and the migration Job (`migrations.mode: job`) took the main Secret (`kubeast-secrets`, or the Secret of `secrets.existingSecret`) whole as their environment, and ai-service took `ai.apiKeysSecret` whole as well. From 0.8.4 each reads only the keys in the table of [Secrets you keep yourself](configuration.md#secrets-you-keep-yourself), by name, as k8s-service has since 0.7.9. The default install changes nothing a service sees except that the keys it does not use are no longer in its environment.

- A key the table lists as required must be in the Secret: a pod whose Secret lacks it stays in `CreateContainerConfigError` and the rollout does not finish, where 0.8.3 started it without the variable. The Secret the chart renders holds them all. For a Secret of `secrets.existingSecret`, check before upgrading; the command in [1.4 of the 0.7.9 page](upgrade-0.7.9.md) shows its key names.
- `AI_APPROVAL_SECRET` is optional: without it ai-service and tool-server start and the AI's write tools are refused with 503, as in 0.8.3.
- `ai.apiKeysSecret`: when it is set, ai-service takes that Secret whole, as in 0.8.3, and reads no model key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`) from the main Secret, where `ai.openaiApiKey` and the others write. Put every model key the AI uses in `ai.apiKeysSecret`, or leave it empty.
- **Move `KUBEAST_AI_KEY_*` to `ai.apiKeysSecret` before you upgrade.** A model setting's `api_key_env` can name a `KUBEAST_AI_KEY_<NAME>` variable besides the four names (the Azure default is `KUBEAST_AI_KEY_AZURE`). Its name is not known when the chart renders, so one kept in the main Secret is no longer in ai-service's environment and that model fails with "environment variable … is not set in ai-service". Created from `ai.apiKeysSecret` it is there as before.
- Any other key you added to the main Secret for one of these services is no longer read. That includes a key named as one of `kubeast-config`, whose value it took the place of, and a lower-case `http_proxy`.
- The chart has no value that gives a service a variable of your own (no `extraEnv` or `extraEnvFrom`), so a key not above has no way back through values. Setting one needs a change to the chart; say so in an issue with the key and the service.
- Redis users: with their keys in the main Secret (`redis.acl.existingSecretHasKeys: true`), no backend holds the others' passwords any more, and the install notes' warning of that is gone.
- Roll the pods (they roll anyway: their spec changes). To see what a pod holds: `kubectl -n kubeast get deploy auth-service -o jsonpath='{.spec.template.spec.containers[0].env[*].name}'` names the variables the Deployment sets, no value.

### 1.11 Two new AI values

`ai.causeCounterCheck` and `ai.causeBriefPath` are new alpha values, also with values kept from 0.8.3 (`--reset-then-reuse-values`). `ai.causeBriefPath` is on by default (it is in the list of [1.16](#116-ai-values-on-by-default)) and `ai.causeCounterCheck` is off; the defaults are in [Configuration](configuration.md).

- Both do something only with `ai.causeMode` on; with it off, setting them changes nothing.
- `ai.causeCounterCheck`: in AI Chat, an answer whose hypotheses name a main cause while another hypothesis is left open, or whose checks found something, gets one more model call before it is kept, with no tools and without the answer's text. If it finds the main cause refuted or asks for an object not yet read, it becomes one note and one more turn within the two notes. Once per answer, with an API key or a subscription alike.
- `ai.causeBriefPath`: in AI Chat, the incident brief gets a section for the request path of the asked workload (the Service in front of it and the Services it calls: ready pods, NetworkPolicy, Warning events, changes; two reads more, within the tool result length, 12,000 characters by default), and the hypotheses rules ask for one Service on that path. No read is forced and no note is added.
- To try the one that is off: `--set ai.causeMode=true --set ai.causeCounterCheck=true`. Both are listed in [Configuration](configuration.md).

### 1.12 Three new switches, off

`ai.causePathObjects`, `ai.causeReadScope` and `features.traceStore.backend: jaeger` (with `features.traceStore.jaeger.services`) are new alpha values. All three are off by default, also with values kept from 0.8.3 (`--reset-then-reuse-values`): the default is `ai.causePathObjects: false`, `ai.causeReadScope: false` and `features.traceStore.backend: tempo`. Off, the chart renders what it rendered before and nothing has to be done when you upgrade.

- `ai.causePathObjects` does something only with `ai.causeMode` on. The objects on the symptom's way that the results so far name (the Service in front of the failing pods, the Services it calls and their workloads' logs, the failing workload's spec, the admission webhook configurations, the cluster DNS ConfigMap, the objects issue rows mark, the spec of the other workloads on the way, the ConfigMaps the failing workload's spec reads; never a Secret) are counted by name: a list of the kind or a read of another object of that kind no longer reads that axis, and the note before the answer names up to four not opened. It makes no read of its own and stays within the two notes an answer may get.
- `ai.causeReadScope` does something only with `ai.causeMode` on. An AI Chat answer ends with a section the server writes from the calls' arguments and the heads of their results (what each log, metric, event, timeline and trace read covered, and how many reads of the state now); an alert investigation's report ends with the same lines. One rule line asks to write a step of the cause no result shows as inferred. No call or read more.
- `features.traceStore.backend: jaeger` reads a trace store that is Jaeger's query api_v3 over HTTP instead of Tempo's API. It was tested with Jaeger 1.57 only; Jaeger 2.x is not confirmed. It is read at `features.traceStore.url`, or, with `features.traceStore.jaeger.services` (at most 5 entries of `<namespace>/<service>:<port>[/path]`), through each cluster's API server as the person (`get` on `services/proxy`, [Target cluster requirements](cluster-requirements.md)); `url` and `jaeger.services` together are refused, and so is a tenant. `features.traceStore.enabled` stays off until you turn it on, and tool-server is unchanged.
- At a URL, the list of service names (`traces_tags` for `service.name`) is not served, since Jaeger's list carries no cluster. Searches and traces by ID still keep to the cluster's attribute.
- With Jaeger, the anomaly rank's trace checks do not run: they are listed as not run, with a text that says the Jaeger store does not provide them, and the store is not read for them.
- `ai.traceSpanTable` is not changed and stays off by default.
- To try them: `--set ai.causeMode=true --set ai.causePathObjects=true --set ai.causeReadScope=true`, and `--set features.traceStore.backend=jaeger` beside the other `features.traceStore` values. They are listed in [Configuration](configuration.md).

### 1.13 VictoriaLogs as the log store, off

`features.logSearch.backend` now takes `victorialogs`; its default is `loki`, also with values kept from 0.8.3. An installation that reads Loki has nothing to do: its screens, requests, answers and tenant checks are as in 0.8.3.

To read VictoriaLogs (v1.55.0 or later, alpha) instead, three values change together. They set the kind of the installation, which every cluster whose own store value has no prefix reads (a cluster can also name its own kind, below):

- `features.logSearch.backend: victorialogs`
- `features.logSearch.labels`, to the dotted names the collector sends: `k8s.cluster.name`, `k8s.namespace.name`, `k8s.pod.name`, `k8s.container.name`, `service.name` (the cluster and namespace fields must be stream fields, [cluster-requirements.md §14](cluster-requirements.md#victorialogs-stage-alpha))
- the tenant, `features.logSearch.tenant` and each cluster's own, as `AccountID` or `AccountID:ProjectID` (numbers), or empty; `features.logSearch.queryMaxBytes` stays 0

Then upgrade with `--reset-then-reuse-values`. There is no migration: the registered clusters' URLs, Services and cluster label values stay as they are. A tenant saved as a Loki name is refused on the next save of a cluster that reads VictoriaLogs, so change it first.

To read the other kind for some clusters only, edit the cluster (Admin → Clusters → Edit) and choose **Store kind**, or write the prefix of its URL or Service value yourself: `victorialogs+https://…`, `loki+loki/loki:3100` ([cluster-requirements.md §14](cluster-requirements.md#victorialogs-stage-alpha)). A value with no prefix reads the installation's kind, and no value saved before this release has a prefix, so nothing is migrated and an installation that sets none reads as before. The tenant, the label names and `queryMaxBytes` follow the kind of the cluster's store, as that page says.

### 1.14 A trace store for each cluster

Migration 38 (`00038_cluster_trace_store.sql`) adds five nullable `VARCHAR` columns to `clusters`: `trace_store_url`, `trace_store_service`, `trace_store_auth_secret_name`, `trace_store_tenant` and `trace_store_cluster_value`. They have no default, no constraint and no index, and every row is NULL after the upgrade. The same `auth-service` start-up or migration Job that applies 37 applies it, and the other services wait for 38.

- A cluster whose five columns are empty reads the installation's `features.traceStore` as in 0.8.3: its requests to the store, the answers of k8s-service and the AI tools' texts and results are the bytes they were. An installation with one Tempo or one Jaeger has nothing to do.
- To give a cluster its own store, edit the cluster (Admin → Clusters → Edit → Trace store, shown while `features.traceStore.enabled` is on) and choose Tempo, Jaeger or VictoriaTraces. The value is saved with the kind as its prefix, `tempo+http://…`, `jaeger+<namespace>/<service>:<port>` or `victoriatraces+http://…`; the prefix is required. A cluster value is required too, since a search without the cluster's own value in it is not made ([cluster-requirements.md §14](cluster-requirements.md)).
- A cluster's own store wins over the installation's: the two are not merged. The cluster's `trace_store_cluster_value` is used, not the one in `features.traceStore.clusters`.
- VictoriaTraces (v0.13.0 tested, alpha) is read through its Tempo API at `/select/tempo`; its tenant is `AccountID` or `AccountID:ProjectID` (numbers, at most 4294967295), sent as the `AccountID` and `ProjectID` headers. A TraceQL query holding `||` is refused for it.
- The chart takes `features.traceStore.backend: victoriatraces`, and accepts `url`, `jaeger.services` and `clusters` all empty (every cluster names its own store). A `url` or `jaeger.services` without `clusters` is still refused.
- A cluster's trace store authentication is a Secret `cluster-tracestore-<id>` in Kubeast's namespace (key `authorization`).
### 1.15 GenAI content in the AI's trace answers

The trace tools (`traces_search`, `traces_get`, `traces_tags`, `traces_metrics`, `traces_compare`, and the trace insights) keep span content out of AI context: the text of what a model was asked and answered in the GenAI, OpenInference and OpenLLMetry attribute conventions (for example `gen_ai.input.messages`, `gen_ai.output.messages`, `input.value`, `output.value`, `traceloop.entity.input`) is replaced by `[redacted: gen_ai content]`, in attribute values, tag values and series labels. The model name, token counts, times and roles stay. There is no value to set.

- An answer without such an attribute is the same bytes as in 0.8.3, with or without a trace store of the cluster's own ([1.14](#114-a-trace-store-for-each-cluster)).
- A TraceQL condition on one of these attributes still matches, and the AI then sees only that a trace matched, not the text.
- Conversations stored before the upgrade keep the tool results they saved.

### 1.16 AI values on by default

**If you keep your 0.8.3 values, the AI features are on after the upgrade.** In 0.8.3 these `ai.*` values were off or did not exist; in 0.8.4 their default is `true`, and a release upgraded with `--reset-then-reuse-values` takes the new default for every one you did not set yourself:

`refuseRepeatedReads`, `toolResultDetails`, `findNamespaces`, `pastHints`, `logReadWhole`, `yamlSpecFirst`, `timelineChanges`, `timelineChangesMore`, `quietChanges`, `faultOnset`, `causeBriefPath`, `causeDiscovery`, `causeMode`, `causeLeanNote`, `causeOneNote`, `causeMetricsFallback`, `causeReverted`, `causeShortTail`, `causeNoteKeepsForm`, `causeNoteDraftAtLimit`, `windowValues`, `windowValuesScoped`, `causeNoteTargetOnly`, `causeNoteKeepDraft`, `causeToolDiscovery`, `causeNoteTurns`, `causeTimeMatch`, `windowValuesGaugeAverage`, `causeDefectNamed`, `alertWhyOrder`, `issuesEndedByObject`, `silenceScopeAll`, `alertWhyTiming`, `endedAcrossTools`, `changeLimitEffect`, `metricsAbsentPrometheus`, `metricNameParts`, `causeNoNote`, `causeClosingObject`, `causeEvidenceVerbatim`, `causeClosingJson`, `causeJsonQuotes`, `causeJsonFirst`, `causeClosingLabel`, `anomalyWorkloadPeaks`, `causeAnswerShort`, `alertRouting`, `causeCurrentStateFirst`, `emptyResultWhy`, `storeWarnings`, `emptyResultWhyRead`, `emptyResultKube`, `traceInsights`.

- What you see: a question in AI Chat that asks why something fails, and every alert investigation, run in the cause question mode (`ai.causeMode`): more tool calls and an extra model call before the answer, so more tokens and a longer wait; tool answers say why they are empty or cut; a pod log read goes through the whole log; the changes view of the timeline is offered to the model. Each value's own words are in [Configuration](configuration.md).
- Nothing new is read from the clusters beyond what the values list; the AI still needs a model and a key (or a Claude subscription) to answer at all, and with `ai.enabled: false` none of this runs.
- To keep 0.8.3's behavior, set every value of the list to `false` in your values. `--set ai.causeMode=false` alone is not enough: the other values read only their own switch, not `ai.causeMode`, so they still change the shape of tool answers, the range of a log read and which extra reads are made. For example:

  ```yaml
  ai:
    causeMode: false
    logReadWhole: false
    toolResultDetails: false
    findNamespaces: false
    pastHints: false
    yamlSpecFirst: false
    quietChanges: false
    emptyResultWhy: false
    emptyResultKube: false
    refuseRepeatedReads: false
    timelineChanges: false
    traceInsights: false
    alertRouting: false
    windowValues: false
  ```

  and the same for every other name of the list.
- A values file copied whole from 0.8.3 (with its `chartVersion` and image tag taken out) keeps the `false` it lists for the values 0.8.3 had, and takes the new default only for the values it lacks, so some of the list stay off and the rest turn on. Set every value of the list yourself.
- Docker Compose is not the chart: its file names only `AI_CAUSE_MODE` and `AI_LOG_READ_WHOLE` (both `false` unless you set them) and no other switch of this list, so they stay off in a Compose install. Only the chart turns the list on.
- Still off by default: `ai.causeNaming`, `ai.edgeGap`, `ai.askOnceMore`, `ai.causeQuestions`, `ai.causeReadScope`, `ai.causeNoiseGuard`, `ai.decisiveLines`, `ai.causePathObjects`, `ai.causeTraceFirst`, `ai.traceSpanTable`, `ai.latencySourceFind`, `ai.causeEndedNote`, `ai.causeEndedFirst`, `ai.causeEndedSaid`, `ai.causeQuestionWider`, `ai.causeCounterCheck`, `ai.causeValueLight`, `ai.toolResultsCompact`. [Configuration](configuration.md) has the full table of defaults.

### 1.17 What works without a switch

A few things of 0.8.4 have no value that turns them off, so they act as soon as the pods run it:

- Rating an answer (the good and bad buttons in AI Chat): a signed-in person's mark is saved at once in `ai_answer_feedback`, and auth-service's AI Usage reads it ([Features](features.md)).
- The next model list: `model_fallbacks` is read each time a saved model setting is chosen.
- The **Incidents** tab of the alert inbox groups alerts by a fixed rule, with no model call ([AI alerts](ai-alerts.md)).

### 1.18 The answers of /health

- k8s-service's `/health` has no `audit.last_error` any more; the `audit` block keeps `writer`, `fail_closed`, `ready`, `write_failures` and `last_error_at`. The text of a failed audit write is in the log.
- auth-service's and session-service's `/health` answer `database` as `connected` or `error`; it was `error: ` and the start of the driver's message.
- A monitor that reads `last_error` or the text after `error: ` should read `last_error_at` or the log.

### 1.19 An audit sink's webhook that redirects

- An audit sink's webhook follows no redirect. An address that answers 301, 302 or 303 never received the rows, and they counted as sent when the page it redirects to answered 2xx; those rows are not sent again. An address that answers 307 or 308 passed them on, and stops doing so with 0.8.4.
- Before the upgrade, check each webhook sink's address and set the one it redirects to (`https://` where `http://` redirects, for example), in the sink's Secret or its `webhook.url`.
- Until then the send fails and is tried again, and the sink's `last_error` names the redirect. The rows wait in the audit log and go out once the address is set. auth-service reads the sink's Secret when it starts, so after changing the Secret alone restart it: `kubectl -n kubeast rollout restart deployment/auth-service`. A `webhook.url` changed with `helm upgrade` restarts it by itself.

## 2. Turning the first rows on

With `firstRows` on, a live list of a kind whose list reads are shared gets its first rows over the WebSocket it already has open, from the one list read as `kubeast:cache` that `listReads` makes, instead of the screen reading the list itself. Each person passes the checks of the shared list read first, and only a read started after their list asked reaches them. A list that cannot take them gets `ROWS_NONE` and its screen reads it as before ([Configuration](configuration.md)). The screens ask for first rows only once `GET /api/v1/cluster/features` has answered ([3](#3-while-the-pods-roll)). So a list opened with the page, on a reload or from an address opened directly, reads itself unless that answer comes first, in which case it may take first rows; either way it shows the same rows. The lists opened in the console after that, and the lists asked again when their socket reconnects, take their first rows.

1. `firstRows` needs `listReads`, which needs `enabled`, `nodes` and `clusterScoped` (and `namespaced` for the namespaced kinds). The chart stops a render with `firstRows` on and `listReads` off, and with `firstRowsCheck` on and `firstRows` off.

   ```yaml
   features:
     sharedWatch:
       enabled: true
       nodes: true
       clusterScoped: true
       namespaced: true
       listReads: true
       firstRows: true
       firstRowsCheck: true   # for a first try: each list is read again as its person
   ```

2. Upgrade with `--reset-then-reuse-values`. k8s-service gains `SHARED_WATCH_FIRST_ROWS` and `SHARED_WATCH_FIRST_ROWS_CHECK`, so its pods roll once.
3. With `firstRowsCheck` on, first rows go only when the person's own read gives the same bytes. `kubeast_shared_first_rows_check_total{result="differ"}` should stay at 0; a `differ` writes one log line with the lengths, the row counts and where the two reads first differ, never a row. Compare mode reads each list twice, so turn `firstRowsCheck` off once it has run under your crowds.
4. `kubeast_shared_first_rows_total{result="sent"}` grows while people open lists. Its `none` and `dropped` reasons say which lists still read as before and why ([Metrics](metrics.md)). A list longer than 2 MiB always reads as before (`big`), and one longer than 256 KiB comes in several frames. A list whose watch was refused (the limit, the grant) reads at once each time until the server answers its watch otherwise, as does a list on a socket that has carried no frame within 5 s of opening. In a tab that is not shown, a list whose turn brings no rows keeps its rows on screen and reads once the tab shows, as after a RESYNC in 0.8.3. If a later turn then brings its rows while the tab is still hidden, the rows are taken and the tab reads nothing when it shows. A list that read at once meanwhile (a refusal) does not read again either.

## 3. While the pods roll

- The screens ask for first rows only once `GET /api/v1/cluster/features` has said `firstRows`. While pods with it on and pods with it off serve together (turning it on or off, or going back to 0.8.3), a screen that asks a pod that does not send them reads the list itself: at once on a shared watch, whose pod sends a RESYNC without first rows, and after up to 15 s on a list with a watch of its own that has no update yet.
- A screen of 0.8.3 asks for no first rows, so it reads its lists as before on any pod.
- In every case the rows a screen shows come from the person's own read or from first rows that passed that person's checks.
- **Live list sockets**: each socket takes its wait from the first frame of the k8s-service it reached, so a socket that reconnects to a pod of the other release takes that pod's.
  - A console of 0.8.3 (a tab loaded before the upgrade, until it reloads) in front of a k8s-service of 0.8.4 reads the ALIVE frames by their type and leaves `everyMs` alone. It keeps its 60 s wait and its 10 s wait for the first frame, and has no 20 s wait for the open: a socket whose upgrade never comes waits for the gateway's 75 s, as in 0.8.3.
  - A console of 0.8.4 in front of a k8s-service of 0.8.3 (a pod not rolled yet, or after a rollback) gets frames that name no beat, so it keeps the 60 s for that socket. The 20 s wait for the open holds whatever the server.
- **The Restart key**: until every k8s-service, tool-server and ai-service pod runs 0.8.4, a restart with the key alone can reach a pod of 0.8.3, which refuses it with 403 and asks the kind's edit. A console of 0.8.3 does not show Restart for the key alone.
- **The bundled PostgreSQL**: its pod is replaced once for the new image, and while the new one starts, requests that need the database fail ([1.6](#16-the-bundled-postgresql-image)).
- **Fields a write request does not read**: a pod of 0.8.3 runs a request that a pod of 0.8.4 refuses for such a field, so a script that sends one gets 400 from some calls and not from others until every pod runs 0.8.4 ([1.7](#17-fields-a-write-request-does-not-read)).

### 3.1 Signing in while the Deployments roll

A person whose permissions do not fit the 3,800 bytes a browser keeps of the sign-in cookie gets a token that holds none of them (the claim `gl`), and every service reads them from auth-service. A service that does not yet know the claim, a pod not yet replaced by the upgrade, sees such a token with no permissions and answers 403 for it.

- **Who.** A person whose permissions, written as 0.8.4 writes them, pass 3,800 bytes with the chart's 4096-bit signing key: Write and Read mixed over a few clusters, or Read on four clusters whose IDs are UUIDs (more clusters when the IDs are short). Such a person could not sign in under 0.8.3. The token is made when the person signs in or refreshes, which is every few minutes. The token an API key is exchanged for and the access token of an OAuth (MCP) grant are the same: they carry the mark on the same rule, when their grants do not fit, so one made during the upgrade gets 403 from a service not yet replaced. One made before the upgrade has all its permissions in it and goes on working.
- **Until when.** Until every Deployment of the release, auth-service included, has rolled; each rolls on its own, so the person gets 403 from a service while that service or auth-service, which it asks for the permissions, still has an old pod. Signing in again does not change it. A sign-in that reaches an auth-service pod not yet replaced does not get a token at all: it answers 500 "Sign-in token too large", as 0.8.3 did.
- **What to do.** Wait for the rollout (`kubectl rollout status` of each Deployment). Nothing else is needed, and nobody has to sign in again once it ends.

## 4. Turning them off

- While the servers run: `{"off": {"firstRows": true}, "reason": "…"}` on `PUT /api/v1/sharedwatch/off`. Each k8s-service reads it within about 6 s, and from then on each list's next turn gets `ROWS_NONE` and its screen reads the list itself; the list reads and the watches stay shared ([Operations](operations.md)).
- In the chart: `firstRows: false` and an upgrade. The k8s-service pods roll and the screens stop asking once `GET /api/v1/cluster/features` no longer says so.

## 5. Rolling back to 0.8.3

```bash
helm history kubeast -n kubeast                        # the revision of 0.8.3
helm rollback kubeast <revision> -n kubeast
```

- **Signing in**: a person whose permissions pass 3,800 bytes signs in on 0.8.4 with a token that carries the mark `gl: 1` instead of the permissions ([3.1](#31-signing-in-while-the-deployments-roll)). 0.8.3 does not know the mark and reads the token's empty permissions, so after a rollback such a person gets 403, and signing in again does not help because of 0.8.3's cookie limit. Before you roll back, give those people fewer roles, so their permissions fit in 3,800 bytes.
- **Database**: nothing to undo. The five columns of migration 38 stay in `clusters`, the tables and columns of migrations 39 to 43 stay too, and the schema stays at 43; 0.8.3 starts on it, since it applies nothing when the database is past the version it requires (37), and it reads `clusters` by column names, so it ignores the new ones. Cluster lists and edits of the display name work in 0.8.3, and the trace store values you saved stay in the columns; after the next upgrade the cluster reads its own store again.
- **Trace store authentication Secrets**: a cluster deleted while 0.8.3 runs leaves its `cluster-tracestore-<id>` Secret behind, since 0.8.3 does not know the name. Delete it by hand (`kubectl -n kubeast delete secret cluster-tracestore-<id>`). A cluster given its own trace store in 0.8.4 reads the installation's `features.traceStore` again in 0.8.3, or gets no trace reads where the installation has none.
- **The bundled PostgreSQL** goes back to `postgres:18-alpine`, so its pod restarts once more. The data stays on its volume.
- **Shared live lists**: 0.8.3 reads the `rows` field a screen sends as nothing, and an off list holding `firstRows` or `checkFirstRows` without them. The screens read their lists as in 0.8.3 once the pods have rolled ([3](#3-while-the-pods-roll)).
- **The Restart key** opens nothing again: a role that restarted with the key alone loses Restart, on its button and through the AI.
- **Fields a write request does not read** are dropped again, and the request runs without them.
- **Secret keys**: `helm rollback` gives ai-service, auth-service, session-service, tool-server, the ModelConfig controller and the migration Job the whole main Secret (and ai-service `ai.apiKeysSecret`) as environment again.
- **Access answers**: k8s-service stops watching the RBAC objects, so a binding or role an administrator removes counts again for up to a minute.
- **Claude subscription**: 0.8.3 does not use a setting's answer length, writes a session transcript for each run in its temporary directory, counts no tokens for a failed run and shows an answer Claude Code stopped going on with as failed. A Claude subscription chosen for the cause conclusion stays chosen, and 0.8.3 keeps the reading model's answer, its record saying `unusable`.
- **Live list sockets**: the console of 0.8.3 waits 60 s again ([3](#3-while-the-pods-roll)).
