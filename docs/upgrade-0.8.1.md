**English** | [한국어](ko/upgrade-0.8.1.md)

# Upgrading from 0.8.0 to 0.8.1

**Changes you must act on: none in the chart's own values.** An install whose signing key, shared secrets or OIDC provider keys were set by hand has a check to make before upgrading ([1.4](#14-keys-and-shared-secrets-you-set-yourself)). A script that signs in with a password, an AI model setting of a provider other than `openai` that names no key variable of its own, and an `openai` setting whose `base_url` is not OpenAI's API may have to change ([1.5](#15-scripts-and-model-settings)). The limit that [Upgrading from 0.7.9 to 0.8.0](upgrade-0.8.0.md#4-what-changes-by-itself) named for a write approved from an AI approval card is gone in 0.8.1 ([4](#4-what-changes-by-itself)).

This page is for an install of 0.8.0 going to 0.8.1: what to check first, what changes by itself, which values to change, what the upgrade does once, and how to go back.
The upgrade command is the one in [Getting started](getting-started.md#upgrade), with `--version 0.8.1`.
Each item names the pull request that made the change.

The commands below use the release name `kubeast` in the namespace `kubeast`; put yours in their place.

## In short

- Run the dry run in [1.2](#12-rehearse-with-a-dry-run) first. Every check that can stop the upgrade stops it there, and nothing changes.
- From 0.7.9 or earlier, upgrade to 0.8.0 first ([1.1](#11-where-you-are)).
- auth-service stops at start on an RSA signing key under 2048 bits, and the services stop at start on a shared secret under 32 bytes. Only values you set yourself can be that small: read their sizes first ([1.4](#14-keys-and-shared-secrets-you-set-yourself), #1194).
- An OIDC provider's RSA key under 2048 bits is not used to check a token, so that SSO sign-in is refused ([1.4](#14-keys-and-shared-secrets-you-set-yourself), #1194).
- The answers of sign-in and refresh carry no token in their body. The console needs nothing; a script that reads the token from that body has to read the cookie or use an API key ([1.5](#15-scripts-and-model-settings), #1195).
- An AI model setting of a provider other than `openai` that names no key variable, or one that holds nothing, no longer gets `OPENAI_API_KEY`, nor does an `openai` setting whose `base_url` is not OpenAI's API ([1.5](#15-scripts-and-model-settings), #1197, #1201).
- The chart checks the values against `values.schema.json`: a value of another type stops the upgrade before anything is rendered ([1.2](#12-rehearse-with-a-dry-run), #1199).
- New passwords are checked against common passwords and this product's words. Passwords chosen before still sign in ([4](#4-what-changes-by-itself), #1189).
- The gateway sends `Cache-Control: no-store` on every API answer, `Referrer-Policy: same-origin` and a CSP with `base-uri 'none'`, and answers a request body past its service's limit with a 413 in JSON ([4](#4-what-changes-by-itself), #1188, #1199).
- A path under `/api/` that no service has is answered 404 in JSON, and a Prometheus at a URL that runs out of time 504 "server did not answer in time": a script that read either answer may have to change ([1.5](#15-scripts-and-model-settings), #1203).
- The chat retention purge runs in session-service with an audit row of its own ([4](#4-what-changes-by-itself), #1199).
- The Deployments are one template file per service; what the chart renders is the same ([4](#4-what-changes-by-itself), #1199).
- The database goes from schema 34 to 35: migration 00035 adds one column, `clusters.log_search_service`, and changes no other table (#1199).
- No value has to change. The new values change nothing until they are set ([3](#3-values-you-must-change)).
- A write approved from an AI approval card drops what the conversation kept of the reads before it, which 0.8.0 did not do, as its upgrade page said ([4](#4-what-changes-by-itself), #1199).
- Back up the database first ([1.3](#13-back-up-the-database)). A rollback to 0.8.0 keeps the 0.8.1 database, which 0.8.0 runs on; the backup is what takes you back to the data of before ([7](#7-rolling-back-to-080)).

## 1. Before you upgrade

### 1.1 Where you are

```bash
helm list -n kubeast                          # CHART kubeast-0.8.0
helm get values kubeast -n kubeast -o yaml    # the values you set yourself
```

From 0.7.9 or earlier, upgrade to 0.8.0 first with [Upgrading from 0.7.9 to 0.8.0](upgrade-0.8.0.md), and let it settle.

### 1.2 Rehearse with a dry run

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.1 \
  -n kubeast --reset-then-reuse-values --dry-run=server > /dev/null
```

It renders 0.8.1 with your values and changes nothing. A check that stops it makes Helm print an error saying what to change. 0.8.1 adds these:

- `values.schema.json`: a value whose type is not the one `values.yaml` gives it stops with the key and the type, such as `ai.askOnceMore: "false"`, a switch in quotes, which a template read as on. Write it without quotes. A key the schema does not name passes ([Configuration — Values schema](configuration.md#values-schema)).
- With `retention.chatDays` set, each session-service pod, its rollout's extra pod among them, counts one more database connection. An install whose sum was within a few connections of `postgresql.maxConnections` stops with the number to raise it to.
- `multicluster.clusterHeaderWaitSec` of 1 to 4, and `modules.console.enabled: false`, stop with what to set. Neither value is in 0.8.0.

### 1.3 Back up the database

```bash
kubectl -n kubeast exec deploy/postgres -c postgres -- pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.1.dump
```

With an external database, use its own backup. [Database: TLS, backup and restore](database-backup-restore.md#backing-up-the-in-cluster-database) has both ways and the restore.

### 1.4 Keys and shared secrets you set yourself

The values the chart makes, and those `install-docker.sh` writes, meet these checks. Only a value you set yourself can fail one. [Getting started — Upgrade](getting-started.md#upgrade) has the commands that read the sizes without printing a key or a value, and how to replace one.

- **auth-service's signing key** (`jwt_private.pem`): under 2048 bits, auth-service stops at start, before it opens the database, and its log names the key file and its size. The chart makes a 4096-bit key and auth-service a 2048-bit one. A key you put there yourself is the Secret named in `auth.signingKey.existingSecret`, a key put into `kubeast-auth-keys` in place of the chart's, or a file in the Docker Compose volume `auth_keys`. A new key ends every session signed with the old one, so everyone signs in again (#1194).
- **The shared secrets** `AI_APPROVAL_SECRET`, `INTERNAL_API_TOKEN` and, with `features.alertInvestigation` on, `ALERT_WEBHOOK_TOKEN`: under 32 bytes, each service that reads one stops at start, and its log names the variable and its length, never the value. The chart makes each 40 characters. A value you set yourself is in the Secret named in `secrets.existingSecret`, put into `kubeast-secrets` in place of the chart's, or in the Compose `.env`. A new `ALERT_WEBHOOK_TOKEN` also changes each cluster's own token, which is made from it (#1194).
- **The OIDC provider's keys**, with `auth.oidc.enabled`: an RSA key under 2048 bits is not used to check an ID token, so the sign-in is refused with `oidc_token` and the auth-service log names the key's `kid` and size. Have the provider sign ID tokens with a key of 2048 bits or more. Password sign-in, where `auth.passwordLogin` allows it, goes on (#1194).

If you upgrade first: on Kubernetes the new pods that stop leave the old pods serving, so their rollouts do not finish until the key or value is replaced. With a signing key under 2048 bits, the other services' new pods refuse the tokens the old auth-service pod goes on signing with it, so nobody can use the console once they serve. With `migrations.mode: job` and a short `INTERNAL_API_TOKEN`, the migration Job stops first and the upgrade fails there, before it changes the database or a workload.

### 1.5 Scripts and model settings

- **A script that signs in with a password** (`POST /api/v1/auth/login`, or `POST /api/v1/auth/refresh`): the answer is `{"user": …}`, with no `access_token` or `token_type`. Have the script read the token from the `kubeast.token` cookie of the answer's `Set-Cookie` header (or the cookie `AUTH_COOKIE_NAME` names), or use an API key ([Security and audit — Sign-in](security-audit.md#sign-in)). A script that sends what it read from the body gets 401 (#1195).
- **A script that reads the API's answers**: a path under `/api/` that no service has, such as `/api/v1/prometheus/…` written for `/api/v1/cluster/prometheus/…`, is answered 404 with `{"detail": "Not found: no API has this path"}` as `application/json`, where the gateway sent the console's page with 200, which a script read as an answer with no data. A Prometheus read at a URL that does not answer within its 15 s is answered 504 "server did not answer in time", where it was 502 "server unreachable"; a refused connection or a name that does not resolve is still 502 "server unreachable". A script that looks for 502 gets 504 for a store that did not answer in time (#1203).
- **An AI model setting of a provider other than `openai`** that names no key variable, or one that holds nothing in ai-service, no longer gets `OPENAI_API_KEY`: an `anthropic`, `gemini`, `google`, `azure` or `azureopenai` setting is then refused before anything is sent ("API key is missing"), and a `custom` or `ollama` setting, or one of another provider name with a `base_url`, is called with no key, or refused naming its key variable when that holds nothing. Open Admin → AI Models and give each such setting the variable that holds its own key (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, a `KUBEAST_AI_KEY_<NAME>` of `ai.apiKeysSecret`, or `OPENAI_API_KEY` itself where that endpoint should have it). A `custom` or `ollama` setting whose endpoint takes no key needs nothing (#1197, #1201).
- **An `openai` setting whose `base_url` is not OpenAI's API**, set through the API or a ModelConfig's `spec.baseURL` (the forms give an `openai` setting none): with no key variable it is refused before anything is sent, saying that it does not get `OPENAI_API_KEY` in place of its own key, and with one that holds nothing it is refused naming the variable. Name the variable that holds that endpoint's key, in Admin → AI Models or the ModelConfig's `spec.apiKeyEnv` (`OPENAI_API_KEY` itself where that endpoint should have it). An `openai` setting with no `base_url`, or one at `https://api.openai.com` or a host under it, falls back to `OPENAI_API_KEY` as before ([Installation and first setup — Enable AI](getting-started.md#4-enable-ai), #1197, #1201).

## 2. Upgrade

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.1 \
  -n kubeast --reset-then-reuse-values
```

- auth-service applies migration 00035 at boot, or the migration Job does with `migrations.mode: job`. It adds one column to `clusters`. auth-service, session-service, k8s-service and ai-service wait for schema 35. In the rehearsals below it took 3 to 93 ms on a nearly empty database.
- `helm upgrade` without `--wait` ends before the pods are ready. Look at them afterwards ([6](#6-after-you-upgrade)): a migration that fails leaves the new pods of the other services beside the old pods of the four services that wait for it, and shows only in those pods and in auth-service's log. With `migrations.mode: job` the Job fails and none of the services change.
- Each Kubeast Deployment gets its new image and rolls one pod at a time. The gateway's pods roll once for its new configuration. Terminals and followed logs open on a pod that stops end as in 0.8.0.
- No 0.8.1 change touches the bundled PostgreSQL and Redis pods.
- `--reuse-values` stops with a hint, as in 0.8.0.
- In six rehearsals of this upgrade from 0.8.0 on kind (Kubernetes 1.37.0, Helm 4.2.4: the chart's defaults, `secrets.existingSecret` with and without another key, an external database, three replicas, and the AI off), `helm upgrade` took 30 to 34 s, and the 0.8.0 pods were gone 13 to 15 s after the first of them was deleted. Six routes asked once a second through it (the gateway, the sign-in keys, the console's page, a list of a cluster, the chat sessions and the signed-in account) got no answer but 200 and none hung, the slowest in 0.55 s; the bundled PostgreSQL pod stayed, and the accounts' passwords, API keys and roles worked after it as before. On Kubernetes 1.29.14 an install of 0.8.0 with `podShutdown.preStopSeconds: 0` upgraded and every Deployment became ready.

## 3. Values you must change

None.

These values are new and off by default, so an upgrade with values kept from 0.8.0 renders what it did, with these settings added as off: `ai.quietChanges`, `ai.edgeGap`, `ai.findNamespaces`, `ai.askOnceMore`, `ai.causeDiscovery` and `features.alertInvestigation.networkPolicy` (#1198, #1201). The ConfigMap gains a line for each of the six, so its checksum changes, and the Kubeast pods that read it roll once, as they do for the new images.

These are new too and render nothing until they are set: `auth.oidc.entraGroups.enabled` (with `graphUrl` and `securityGroupsOnly`), `features.prometheus.tenant`, `features.logSearch.labels.podInMetadata`, `features.logSearch.service`, `features.logSearch.proxy.concurrency`, `features.logSearch.proxy.queueSeconds` and `features.logSearch.urlConcurrency` (#1197, #1199).

`multicluster.clusterHeaderWaitSec` is new, with the 20 s k8s-service waited for a cluster's response headers before, which was a number in the code; k8s-service gets it as `MC_CLUSTER_HEADER_WAIT_SEC` (#1184).

`modules.console.enabled` (true) and `modules.dashboards.enabled`, `modules.deploy.enabled` and `modules.ci.enabled` (false) are new; the contracts of the last three give the gateway no location yet, so the render with each of them on is the defaults' (#1199).

`ai.causeNaming` and `ai.faultOnset` are off by default, as in 0.8.0, and do more when on: [Features](features.md) says what (#1198, #1199).

Turn a switch on with another `helm upgrade`, once this one has settled. Each is alpha: its key or behaviour can still change or be removed. "Stages of new values" in [Configuration](configuration.md#stages-of-new-values) says what has been run with each. `ai.edgeGap` changes nothing without `features.callGraph.enabled`, and the chat's line and the `near_time` argument of `ai.quietChanges` come with `ai.timelineChanges` only.

## 4. What changes by itself

**Sign-in and passwords**

- `POST /api/v1/auth/login` and `POST /api/v1/auth/refresh` answer `{"user": …}`. The session token is set only in the HttpOnly cookie, as before. The API key exchange (`POST /api/v1/auth/token`) still answers its token in the body (#1195).
- A new password is refused when it is on a list of 20,000 common passwords, in any case, or holds a word of this product (`kubeast` and the service names) with separators or the usual stand-ins, at sign-up, in an admin's form and file, and on one's own change. Its length counts characters, not bytes. Signing in reads no rule, so a password chosen before still signs in until it is next changed ([Security and audit — Passwords](security-audit.md#passwords), #1189).
- A refused password leaves a failure row whose `error` is `password_rule`, at sign-up and on one's own change too, and an admin's creation's row no longer holds the rule's words. One's own change checks the current password before the new one's rules.
- An `admin.password` the rules refuse leaves one warning line at start, naming neither the value nor the rule, while the admin account still opens with it.

**Keys**

- auth-service reads its signing key right after its configuration, before the database, so "JWT keys loaded" comes before the database's lines in its log (#1194).
- A `json` audit webhook whose `hmacSecret` is under 32 bytes leaves one warning per sink at start; the sink signs with it as before.

**Gateway and request bodies**

- Every answer under `/api/` carries `Cache-Control: no-store`, `Referrer-Policy` is `same-origin` and the CSP's `base-uri` is `'none'`. `Cache-Control` and `X-Content-Type-Options` go out once. The event streams send `Cache-Control: no-store` and name their charset, and the token checks' refusals go out as `application/json` with the same body. An Ingress or proxy in front keeps these headers as they come ([Security and audit — Gateway response headers](security-audit.md#gateway-response-headers), #1188).
- The gateway's locations take the request bodies their services take: 4 MiB for k8s-service, 1 MiB for ai-service, auth-service and session-service. A larger body is a 413 in JSON naming the limit, where every location refused a body past 1 MiB with nginx's HTML page. auth-service, k8s-service and session-service answer a body read past their limit with 413, where the handler answered 400 or 500, and ai-service holds a body sent without a length to its limit (#1199).
- A path under `/api/` that no gateway location routes is a 404 in JSON (`{"detail": "Not found: no API has this path"}`) with the gateway's headers and `Cache-Control: no-store`, where it went to the console's page with 200. A longer prefix, a regex or a module's `^~` location still takes its paths, and `/api` without the slash and every path outside `/api/` still go to the console (#1203).
- k8s-service, auth-service and session-service unescape a route parameter once when the client escaped the path otherwise than Go does. k8s-service answers 400 for a namespace or object name client-go would refuse, before anything reads the cluster (#1199).
- An access request's reason and decision note, and a sign-off note, are counted in characters (#1199).

**Services without the chart's settings**

- auth-service, session-service and ai-service run with `DEBUG` off when it is not set, as k8s-service did. The chart and `install-docker.sh` set `DEBUG=false` already, so their installs run as before. ai-service no longer serves `/docs`, `/redoc` and `/openapi.json` at its own address, which the gateway did not route (#1191).

**Log search**

- A person's answer to `get pods/log` is kept up to a minute in each k8s-service pod, as the other access checks are, so a removed binding stops that person's searches within the minute. A read whose time runs out while its answer is read is a 504, where it was a 502 (#1199).
- The AI's log tools answer a busy log store as `{"status": "busy"}`, a failed call in their `ai.tool.call` row. A store is busy only with `features.logSearch.service`, a cluster's store Service or `features.logSearch.urlConcurrency` set.

**AI model settings**

- A setting of a provider other than `openai`, and an `openai` setting whose `base_url` is not OpenAI's API, never gets `OPENAI_API_KEY` in place of its own key ([1.5](#15-scripts-and-model-settings), #1197, #1201). Custom / Other in the forms offers no key variable, and **Test** and **Create** wait until a provider that needs a key has one named.
- Gemini's connection test sends the key in the `x-goog-api-key` header (#1191).
- On an OpenAI-compatible endpoint that is not a provider's own API, DeepSeek's thinking mode, Mistral's 422s and chunked answers, a tool call written as text and a refused `tool_choice` are handled as [Getting started](getting-started.md#4-enable-ai) says. The requests to the providers' own APIs are the bytes they were (#1198).
- Behind a LiteLLM proxy with `drop_params` off, a value the model behind it refuses ("does not support temperature=0.7", as LiteLLM answers for a Claude model that takes only `temperature=1`) is left out and the call is sent again, as the parameters LiteLLM lists were in 0.8.0. On 0.8.0 every chat and alert investigation on such a model failed with that 400. A `drop_params: true` set in the proxy for 0.8.0 can stay ([Getting started](getting-started.md#4-enable-ai), #1201).

**AI chat**

- A write approved from its card, also one that failed part of the way or that a shutdown cut, drops what the conversation keeps of the reads before it, in the database and in the ai-service pod that ran it. The other pods read the cluster again for an answer begun after the message the run leaves in the conversation. A rejected write drops nothing. The same read is no longer answered for five minutes with what was there before the write, which [Upgrading from 0.7.9 to 0.8.0](upgrade-0.8.0.md#4-what-changes-by-itself) named as a limit of 0.8.0 ([Running more than one replica](high-availability.md#what-changes-with-more-than-one-pod), #1199).
- The approval card, also the note of a write whose run came back after its approval was ended, and the password refusals show the server's sentences in the reader's language; the answers carry `result_key`, and `code` and `values`, beside the English text, which stays (#1199).
- A namespace ranking (`anomaly_rank`, `GET /api/v1/namespaces/{namespace}/anomalies`) answers `no_baseline` only when its checks compared three values or more; a script that read it with one or two values no longer finds the key. Every other answer is the bytes it was (#1199).
- On the Alerts page, the floating chat is told when the inbox read is refused, with the server's reason, where it was sent nothing of the page (#1201).

**Retention**

- With `retention.chatDays` set, session-service deletes the chats past it, one pod at a time, and writes its own `admin.retention.purge` row with `chat_days`, `chat_cutoff`, `sessions`, `tool_approvals`, `failed_windows` and, when there are any, `open_approvals`. auth-service's row for the other windows no longer holds those fields, also where `chatDays` is 0. A report or alert rule on them reads session-service's row (#1199).
- A purge's batch that the database cuts at its statement limit is tried again with half the rows, and a run the pod's stop cuts writes its row (#1196).

**Audit store, database and clusters**

- An audited action is refused at once while the last audit store check failed, and the check runs again in the background, where each action waited for the 2 s ping before its 503. A row the database refuses for its text, or one begun past its caller's deadline, refuses no one. Once the database is back, a pod whose last check failed less than 30 s before still refuses the requests that reach it until a check started after that has passed, at most the 2 s an answer is kept and the check, so with more than one replica a request sent again goes through ([audit log plan](audit-log-plan.md), #1187, #1195).
- A token's version is read for at most 2 s. While auth-service cannot read it within that time, its own routes answer 503 and the other services judge a request on their last answer while it is less than 5 minutes old ([Security and audit — Open connections](security-audit.md#open-connections), #1185).
- A database connection attempt of the auth-service, session-service and k8s-service pools gets 5 s for each address, where pgxpool gave it two minutes. A `connect_timeout` above 0 in `DATABASE_URL`, or `PGCONNECT_TIMEOUT` when the URL has none, sets another limit (#1186).
- An open breaker's trial whose call to a cluster began keeps its period, so a cut-off cluster's requests get 503 at once between trials (#1184).
- The Prometheus query cache keeps at most 8,192 answers and 16 MiB in each k8s-service pod (#1193).
- A call to a store or a cluster that ran out of time reads "server did not answer in time" in what the screens and the API say of it, where it read "server unreachable", which stays for a refused connection or a name that does not resolve. A Prometheus read at a URL that does not answer within its 15 s, as Thanos Query waiting on a store that is gone, is a 504, where it was a 502, as the log, trace, flow and alert stores answer their timeouts; a Prometheus or OpenCost read through the API server keeps the status it had (#1203).
- Helm release pages, the Helm Releases list and Cluster Hygiene's check for removed APIs read each release's newest revision from its one Secret: a metadata-only `list` of the release Secrets (`owner=helm`), then a `get` of that Secret by name, where Helm listed every revision with its data and decoded each. The History tab lists the Secrets ten at a time and decodes only the fields it shows. The answers are Helm's, and k8s-service's memory for these reads no longer grows with the revisions a release keeps. The reads of a person whose role on a cluster allows `list` but not `get` on Secrets go through Helm as before, with the same answer; Kubeast's Write and Admin groups (`edit`, `cluster-admin`) hold both, and the Read group holds neither, as before (#1203).
- `GET /api/v1/cluster/issues` reads `namespace`, which 0.8.0 left aside: with one, it reads that namespace's pods, workloads, PVCs and Warning events, and the nodes as without it, and a grant limited to namespaces gets 403 for a namespace outside its list; with none, it reads as before ([Operations — Dashboard quick actions](operations.md#dashboard-quick-actions-issues--optimization--storage), #1201).

**Screens**

- A Helm diff is drawn as elements kept to what diff2html writes, and a link to another host shows that host after its words (#1190). Light colour mode's state dots, warning bars, a tab and a filter's ring and a sign-off note take colours that meet their contrast, and filled state buttons take a shade on hover (#1199). Addresses and the settings the browser keeps are as in 0.8.0.
- The sidebar, the routes and the drawer's tabs come from the console module's contract. Addresses, menus, their order and who may open each are as in 0.8.0. The permission catalog and the audit actions are made of what the core and the console declare, and the AI tools offered are the turned-on modules' tools, console's being every one: the same keys, actions and tools (#1199).
- A button that opens a list or a panel says whether it is open, a screen reader is told what a YAML Apply came to and where the node map ends, the shared confirm window and the drawer's and Cluster View's Delete windows open on Cancel, Tab from the drawer's YAML editor stays in the drawer, links take the console's focus outline, five pickers grow with a longer label, and Cluster View's search box shows its placeholder whole (#1201).

**Chart**

- With the chart's defaults 0.8.1 adds no chart object, ClusterRole or Role. Of what it renders, the gateway's configuration changes (the headers, body limits and JSON 404 above), the ConfigMap gains the six lines of [3](#3-values-you-must-change), and k8s-service gains `MC_CLUSTER_HEADER_WAIT_SEC`. The ConfigMap's change moves the `checksum/config` annotation of six Deployments, and the gateway's moves its `checksum/nginx-config`, so their pods roll.
- With `migrations.mode: job` and `networkPolicy.enabled` (the default), the hook NetworkPolicy `<release>-migrate-hook` also allows DNS (UDP and TCP 53 to `networkPolicy.dnsNamespace`), as `<release>-allow-dns` does, so a fresh install's migration Job can look up an external database's host name before the release's own resources exist; it stopped in pre-install with `failed to ping database … context deadline exceeded` under a network plugin that enforces NetworkPolicy. An upgrade in job mode had `allow-dns` already. The hook policy is made again for each hook and removed after it. With the default `migrations.mode: startup` there is no hook and nothing of this renders (#1203).
- The Deployments are rendered from `templates/deployment-<name>.yaml`, one per service, in place of `templates/deployments.yaml`: `helm template --show-only` and a post-renderer that reads the `# Source:` line take the new names. A value the ConfigMap refuses now stops the render in another file's name.
- The packaged chart leaves out its unit tests (#1192). No value is renamed or removed.

## 5. One-time effects of this upgrade

- The Kubeast pods are replaced, one at a time, for their new images, and the gateway's pods for its new configuration.
- A 0.8.0 console page left open during the upgrade draws the 0.8.0 screens until it is loaded again. Opening a screen whose code the 0.8.1 frontend no longer serves loads the page again by itself.
- Migration 00035 adds `clusters.log_search_service` (#1199).
- With `retention.chatDays` set, the first purge of session-service runs at its start.
- The bundled PostgreSQL keeps its pod.

## 6. After you upgrade

```bash
helm list -n kubeast                 # CHART kubeast-0.8.1
kubectl -n kubeast get pods          # every pod Running and ready
helm get notes kubeast -n kubeast    # the install notes
```

Where a pod does not become ready, `kubectl -n kubeast logs deploy/<service>` says why: a key or shared secret too small is in its first lines ([1.4](#14-keys-and-shared-secrets-you-set-yourself)), and `kubectl -n kubeast logs deploy/auth-service` says whether a migration failed.

## 7. Rolling back to 0.8.0

```bash
helm history kubeast -n kubeast                        # the revision of 0.8.0
helm rollback kubeast <revision> -n kubeast
```

- **Database**: `helm rollback` runs no Down migration, so `clusters.log_search_service` stays. The 0.8.0 services wait for schema 34 or later, which schema 35 meets, and they do not read the column, so a cluster whose log store is a Service has no log search on 0.8.0. A backup taken before 0.8.1 is restored as [Database: TLS, backup and restore](database-backup-restore.md#restoring) says; migration 00035 adds the column only where it is not there. In the rehearsals a backup taken on 0.8.0 and restored with `pg_restore --clean --if-exists --no-owner` into a new 0.8.0 install held the same accounts, audit rows and clusters, the admin and the other accounts signed in with their passwords from before, and the upgrade to 0.8.1 after it applied migration 00035 once. In the rehearsals `helm rollback` took 13 to 33 s, 0.8.0 started on the schema 35 database with no migration error, its own end-to-end tests of the main screens passed there, and the upgrade back to 0.8.1 had nothing to migrate.
- **Sign-in**: 0.8.0's sign-in and refresh answers carry the token in their body again. 0.8.0 takes passwords the new rules refuse, and counts their length in bytes again.
- **Keys and shared secrets**: 0.8.0 takes a signing key, a shared secret and an OIDC provider key of any size.
- **The gateway**: 0.8.0's headers and its 1 MiB limit on every location come back, and a path under `/api/` that no service has goes to the console's page with 200 again.
- **Helm reads and timeouts**: 0.8.0 decodes every revision of a release again for its detail and History, the Helm Releases list and Cluster Hygiene, so a release keeping many revisions raises k8s-service's memory with each read again; a Prometheus at a URL that runs out of time is a 502 "server unreachable" again.
- **Retention**: with `retention.chatDays` set, 0.8.0's auth-service purges the chats again, in its one row. The rows session-service wrote stay as written.
- **AI model settings**: 0.8.0 gives a setting of any provider but `openai` and `claude-code` that names no key variable, or one that holds nothing, `OPENAI_API_KEY` again, and an `openai` setting with another `base_url` too. Behind a LiteLLM proxy with `drop_params` off, a chat or investigation on a model that refuses a value fails with that 400 again.
- **AI chat**: after a write approved from its card, 0.8.0 answers the same read for five minutes with what was there before the write again.
- **Screens**: 0.8.0's frontend draws the 0.8.0 screens, and the settings the browser keeps are read as 0.8.0 wrote them: 0.8.1 writes the same keys with the same values.
- **AI switches and the new values**: 0.8.0 reads none of them.
- **API answers and audit rows**: `GET /api/v1/cluster/issues` leaves `namespace` aside again. The audit rows 0.8.1 wrote stay as written.

## 8. Docker Compose

Upgrade from the checkout. The script keeps the passwords and keys in `.env`; a line you added goes, so add it again after the script, or run the script with `--skip-env`. Give it the gateway port you use:

```bash
cd Kubeast
docker compose exec -T postgres pg_dump -Fc -U kubeast kubeast > kubeast-before-0.8.1.dump
git fetch --tags && git checkout v0.8.1
./install-docker.sh --port <your port>
```

If you set `KUBEAST_TAG`, set it to `v0.8.1` or unset it.

- **The keys and shared secrets** of [1.4](#14-keys-and-shared-secrets-you-set-yourself) apply to Compose too: a key file you placed in the `auth_keys` volume, and `AI_APPROVAL_SECRET` and `INTERNAL_API_TOKEN` in `.env`. `install-docker.sh` writes 64 characters for a new `INTERNAL_API_TOKEN`; one already in `.env` is kept.
- **The new switches**: Compose sets none, so each is off. To turn one on, set its variable to `true` in `.env`: `AI_QUIET_CHANGES`, `AI_EDGE_GAP`, `AI_FIND_NAMESPACES`, `AI_ASK_ONCE_MORE`, `AI_CAUSE_DISCOVERY`, `ALERT_INVESTIGATION_NETWORK_POLICY`.
- **The same as the chart**: the migration, the sign-in answer, the password rules, the gateway's headers, limits and JSON 404, the model settings' keys, the chat retention in session-service, the Helm reads and the answers of a call that ran out of time.
- **Rollback**: `git checkout v0.8.0 && ./install-docker.sh --port <your port>`.
