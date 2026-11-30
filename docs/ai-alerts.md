**English** | [한국어](ko/ai-alerts.md)

# AI and alerts

## Connecting AI agents (MCP server)

If you give Claude Code, Cursor or another agent a kubeconfig to access your cluster:

- the audit log does not identify the person behind each action
- the agent has more permissions than the person using it
- the model receives unmasked Secret values

To connect the agent without a kubeconfig, use Kubeast's MCP server at `/api/v1/ai/mcp` over [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports).

The agent connects with one API key and can use the same read tools as the chat. Per-cluster roles and impersonation limit those tools to the permissions of the person using the agent.

- Results are masked before they go to the model. Secret values are always removed.
- Turn on `ai.redaction.pii` to mask email addresses as `<EMAIL_1>`. Within one text, the same address gets the same number. Phone numbers, resident registration numbers and card numbers appear as `<REDACTED:phone>`, `<REDACTED:rrn>` and `<REDACTED:card>`. If you also turn on `ai.redaction.numbered` (off by default), each value gets its type and a number, such as `<EMAIL_1>` or `<PHONE_1>`. The same value keeps its number within a call. Names, street addresses and other free text have no fixed pattern to mask. Keep them out of logs and attributes at the point of collection.
- Kubeast records every call as `ai.mcp.call`. If it can't write the audit entry, it refuses the call.
- By default the server offers no write tools. If the operator enables `mcp.writeTools`, only keys with a Write ceiling can use them.

```bash
# After issuing a key in Settings → API keys (set clusters and role ceiling), register it with the agent
claude mcp add --transport http kubeast https://console.example.com/api/v1/ai/mcp \
  --header "Authorization: Bearer $KUBEAST_API_KEY"
```

For Cursor, put the server in `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "kubeast": {
      "url": "https://console.example.com/api/v1/ai/mcp",
      "headers": { "Authorization": "Bearer <your Kubeast API key>" }
    }
  }
}
```

Keep the config file out of shared repositories because it contains the key. Kubeast accepts the key only in the `Authorization` header. MCP clients can't use OAuth sign-in. If a client offers to sign in after a 401, check for a missing or incorrect key.

- Turning it on: `mcp.enabled: true` (`MCP_ENABLED` in compose). Off by default; when off, the path does not exist.
- Permissions:
  - `ai.mcp.use` on that cluster. The system Read and Write roles include it, and Admin has everything.
  - `ai.tool.<name>` for each tool to be used. Read gets only the 53 read tools; Write gets all of them plus the write preview `k8s_diff`. `hygiene` and `hygiene_history` are visible on a cluster to whoever may read its report: an Admin grant there (`resource.hygiene.scan`) or `admin.hygiene.read`. The other Admin reads (`audit_search`, `nodes_*`, `access_review`, `ai_usage`, `access_requests`, `audit_integrity`, `investigations`, `ai_models`, `session_recordings`) are visible only to whoever holds the `admin.*` permission of their screen.
  - `list_clusters` tells the connected person which clusters and tools they can use. The other tools require the `cluster` argument and do not fall back to the default cluster.
- Authentication: an API key (`kbk_…`) or an access token in the `Authorization: Bearer` header.
  - The server exchanges the key for a short-lived token, and the exchange is audited too. Once the key is revoked, the next call is refused.
  - There is no session (stateless), so every request is checked, and multiple replicas work.
- Audit: calls outside the permissions are recorded too, as `failure`. The `after` of `ai.mcp.call` holds:
  - the tool, cluster and masking statistics
  - the credential (`credential.akid` = key id)
  - the client (User-Agent)
  - `write`: whether it is a write tool
- Write tools (`mcp.writeTools: true`, `MCP_WRITE_TOOLS` in compose, off by default): the chat's 14 write tools (apply, create, delete, patch, annotate, label, scale, rollout, exec, cordon, CronJob suspend and run now …) also appear for **keys whose role ceiling is Write**.
  - Pod exec and rollout undo also need the screens' permissions, `resource.pod.exec` and `resource.workload.rollback`. A Write ceiling does not hold them, so such a key is not offered exec and a call is refused with the permission's name; a key whose ceiling and owner hold them runs both. Every other call also needs what its screen asks, `resource.<kind>.<verb>` for the kinds it names ([Features](features.md)).
  - The chat's approval card (`ai.writeApproval`) does not exist in MCP. The agent can do only as much as that person can do on that cluster, with a permanent role or a temporary role obtained through an [access request](configuration.md) (`accessRequests`).
  - Every call is audited with `write: true` and what it was asked to do, credentials masked (a command, or the length and masked start of a patch or manifest).
  - The tool annotations (`destructiveHint`) are set honestly, so clients such as Claude Code ask the user to confirm before the call.
  - Objects managed by Argo CD follow the guard mode: `block` refuses ("change it in Git"), and `warn` runs and adds a warning to the first line of the result.
  - When permissions fall short, the agent files an access request itself with the `request_access` tool and tries again. Once an admin approves it, the request is applied within a minute.

## Alert → AI investigation (Alertmanager, Grafana)

When an alert fires, Kubeast investigates it using read-only tools and saves a report. An operator reviews the findings and makes any changes.

Alert investigations are off by default. To enable `features.alertInvestigation.enabled`, you must also enable `auth.impersonation.enabled` and `ai.enabled`. The chart refuses to render otherwise.

- Point an Alertmanager webhook receiver at `POST <Kubeast URL>/api/v1/alerts/webhook?cluster=<cluster ID>`. Set `http_config.authorization` to use `ALERT_WEBHOOK_TOKEN` as a Bearer token. The chart generates the token in kubeast-secrets. Send the standard Alertmanager v4 payload.
  - For Grafana alerting, put the same URL and Authorization header (Bearer, the token) on a webhook contact point. The Grafana 13 webhook body has the same fields Kubeast reads, so it is accepted as is.
  - An incorrect token returns 401. An unknown cluster or a disabled feature returns 404.
- Kubeast accepts `firing` alerts whose `severity` label matches `severities` (critical and warning by default). For a repeat with the same cluster and fingerprint within `dedupeHours` (24), it only increments `repeat_count`. Alertmanager resends every 4 hours.
  - Kubeast records alerts as `skipped` once webhook investigations exceed `maxPerHour` (6 per hour) or `dailyTokenBudget` (200,000 tokens per UTC day). Investigations requested from the inbox with "Investigate now" have a separate `manualDailyTokenBudget`. In 657 runs on a dev install, an investigation used about 60,000 tokens, so 200,000 covers roughly three per day. With `evidenceCheck` or `ledger` on, the instructions accompany every model call and the model may be asked for the report again, reducing that number. Set a cap or budget to 0 for no limit.
  - The hourly cap applies across ai-service replicas. A PostgreSQL transaction lock serializes the count and insert, so concurrent alerts on different replicas can't push the hour past `maxPerHour`.
  - Set `automatic: false` to keep alerts in the inbox without starting webhook investigations. These alerts count as `automatic_off`. Users can still investigate them manually. Setting `enabled: false` disables the inbox as well.
  - Each webhook message starts at most 100 new investigations. Resolved and filtered alerts don't count, nor do alerts that join a recent investigation. Extra alerts stay in the inbox as `skipped` with the reason "investigation cap". On the next resend, the alerts already investigated join their existing investigations, allowing the next alerts to run.
  - If the same alert is skipped again within `dedupeHours`, Kubeast updates the repeat count, last-seen time and latest reason on the existing skipped row.
  - If copies of the same alert arrive together, on one replica or across several (an Alertmanager HA pair or two ai-service pods), Kubeast processes them in turn under a lock on the alert's inbox row. The first queues the investigation and the others join it.
  - When the model provider **refuses because of a credit or key problem**, investigations pause. For a subscription, this is the usage limit, and the pause lasts until the time it lifts.
    - That alert becomes `failed` ("provider refused (credit)…").
    - Alerts arriving in the following `providerPauseMinutes` (30 minutes, 0 = off), and alerts already queued, become `skipped` ("paused: …until …").
    - This way, a blocked provider is not called again for every alert.
  - Rate limiting (429) and outages are temporary, so they do not pause it.
  - The response comes right away: `{accepted, duplicate, filtered, skipped, capped, resolved, automatic_off, stored}` — `capped` counts the alerts past the 100 new investigations of the message, and every alert lands in exactly one of the seven.
- **Investigation**: one worker processes queued alerts one at a time (only once, even with multiple replicas).
  - Before starting a queued investigation, the worker checks whether its kind is still enabled, the provider is paused or earlier runs have spent that kind's daily budget. If any check prevents the run, the worker records `skipped`. Usage counts at completion, so each replica can exceed the budget by the run that crosses it.
  - A run that fails after model calls keeps the tokens they used, in its row and its audit row (with an API key; Claude Code reports usage only when its turn ends).
  - With `ai.redaction.pii` and `ai.redaction.numbered` on, the alert and every tool result of one investigation number personal values from one table, kept in memory for that run only: the same address has one number in the alert's labels and in each log line, so the model can tie them without reading it. A new value takes a number past every one the alert or a tool result already holds (an earlier report it reads, say), so a number never stands for two people; the same value in another investigation gets another number. The report and the audit rows keep the placeholders.
  - auth-service issues a token valid only for this investigation's cluster. It lasts 10 minutes.
    - The token has the permissions for the 53 read tools, plus `resource.objects.read` for lists and details and `resource.pod.read` for log store search. Helm, policy report, cost, log file, NetworkPolicy, network flow, network drop and top talker tools aren't available because the token lacks their permissions.
    - With `features.alertInvestigation.networkPolicy` on (off by default) it also holds `resource.networkpolicy.read`, so the investigation is offered `network_policy_check` and `network_policy_effective`, and its prompt says to check with them whether a NetworkPolicy allows a call that times out, is refused or is reset before blaming either end. The ClusterRole below already reads NetworkPolicies; nothing else changes.
    - When the alert has a `namespace` label, the token is limited to the alert's Namespace.
    - The token can call one auth-service route, the cluster list used by `clusters_list`. It returns only that cluster's row. Other routes return 403. Turning off `features.alertInvestigation.enabled` also disables this token on auth-service.
  - Requests reach the cluster as user and group `kubeast:investigator`: a read-only ClusterRole with no Secrets, exec or writes (`templates/impersonation-investigator.yaml`).
  - To let the investigation read CRDs too (Kyverno PolicyReport, Argo Rollout, KEDA ScaledObject, etc.), add read rules to `extraRules`, with verbs get, list and watch only. The render refuses `apiGroups "*"`, Secrets, exec, proxy, tokens and wildcard resources.
  - Apply the added rules again to every cluster that sends alerts (`scripts/render-target-rbac.sh`).
  - To select a ModelConfig by name, set `model`. Otherwise Kubeast uses the model chosen for alert investigations, then the default model ([Features](features.md), “Which model answers what”). "Investigate now" uses its own selected model or falls back to the webhook's model. Stronger models are better at diagnosing difficult problems, but take longer and cost more.
    - A choice changes neither budget: `dailyTokenBudget` and `manualDailyTokenBudget` count tokens, not money, whichever model answers. On a more expensive model the same budget costs more, and a model that uses more tokens for one investigation gets through fewer a day; lower the budget with the choice when the cost matters. `timeoutSeconds` holds a slower model too: an investigation it has not ended by then is `failed`, so raise it with the choice when that happens.
    - A provider pause holds both kinds while they run on the same model, whichever of them was refused. While "Investigate now" has a model of its own, a refusal holds the kind that was refused alone.
  - An investigation makes up to `maxSteps` (8) model calls, plus one more if `evidenceCheck` or `ledger` requests the report again. The overall limit is `timeoutSeconds` (300). To get a final answer, Kubeast disables tool use on the last call. It omits the tools, or, for provider `anthropic`, sends the same tools with `tool_choice` set to `none`.
  - With `ai.ruleCards.investigations` on (the default), the first message also holds at most two rule cards picked by the alert's name and labels (a listed alert name first, then a reason such as `OOMKilled` in a label value): for that kind of failure, the checks that often find its cause, in order, each with the tools that answer it, only those the investigation is offered. With `ai.ruleCards.symptoms` on as well, the alert's name read as words, the labels that describe it (`reason`, `condition`, …) and its `summary`, `description` and `message` are searched for a symptom too, the alert's own name and labels first. The alert only picks among the cards, none of its text goes into them, and no model step or tool call is spent. The cards and how to add your own are in `ai.ruleCards` ([Features](features.md)).
  - The alert's labels and annotations are kept apart in the prompt as "untrusted data".
  - Of the alert's `generatorURL` the model gets only the rule's expression, as `expr`: the `g0.expr` of the graph link that Prometheus, Thanos Ruler and the rulers made like them send. The address of the server that sent the alert (scheme, host, port, path) is left out, and a link with no expression, such as a Grafana-managed rule's page, adds nothing. The Alerts inbox and the report window show the link as it came; the AI tools that read them (`alerts_inbox` with `alert_id`, `investigations` with `investigation_id`) give the same `expr` in place of the link and leave out the Alertmanager's address.
  - `rules`, `changesFirst` and `narrowFirst` (all on by default) change how a run starts. Any one writes time windows counted from the alert's start into the first message: metrics `window.metricsMinutes` (15, 1–360) either side, logs from `window.logsMinutes` (5, 0–1440) before, changes from `window.changesHours` (4, 1–168) before, each ending now at the latest. The logs window also ends an hour after the start at the latest and is never longer than a day, the log search's longest range (`LOG_SEARCH_MAX_RANGE`), so an alert that started days ago has its logs read near its start.
    - `rules` adds to the prompt: read in those windows, look at what changed first, follow a failure back to the change that caused it, name a change a cause only when its time and object match the symptom, quote error messages as they are, and keep facts apart from hypotheses. The report then has six sections: Summary, Scope (affected · checked and normal · changed for another reason · not looked at), What I checked, Likely cause (cause → … → symptom), Ruled out and Next steps.
    - `changesFirst` calls the `timeline` tool with `view: changes` for the change window and the alert's namespace before the first model call (step 0: a tool call like any other, with its `ai.tool.call` row at iteration 0, masking and the model's result limit, and no model call spent). The first message names the call, and the model reads its answer as that call's tool result after the first message, as it reads its own calls; on a Claude subscription the answer is in the first message between markers instead, since Claude Code fills tool results only for the calls it makes. When the tool is not offered, fails or answers without the changes view, the run goes on without it and a line under the report says why.
      - With `ai.quietChanges` (off by default) that answer also has `config_in_use`: the ConfigMap and Secret writes of the window with their keys (names only), earlier writers and the workloads whose running pods use them, those in use first and the nearest to the window's end first ([AI features](features.md)). The prompt is as it was.
    - `narrowFirst` also runs `anomaly_rank` at step 0 if `features.anomalyRank` is available. It queries the alert's namespace over the narrowing step's own metrics window, in whole minutes and for at least 5 minutes. The single call gets an `ai.tool.call` row at iteration 0. Its findings reach the model after the changes and in the same form. If the tool isn't offered, the alert has no namespace, or the call fails or returns no findings, the investigation continues. A line below the report explains why it skipped the result. If most values lack data from the preceding window, `no_baseline` comes first in the result, as in chat. The investigation prompt doesn't name it. With `features.callGraph` on, the tool sorts findings by `call_order` and the prompt asks for the calls once. With `rules` on, the report's Likely cause chain supplies the only path instruction.
  - With any of `rules`, `changesFirst`, `narrowFirst`, `evidenceCheck`, `ledger` or `features.callGraph` on, each tool result the model reads starts with its call number (`[call 3]`, the call's place in the report's tool calls, step 0 being call 1), and the prompt has the model name calls by it. With all of them off the results reach the model as before.
  - `ledger` (on by default) has the report end with an `rca` block: the causes (object, kind, start, the calls that show it), the path from cause to symptom, what was ruled out, whether there is a fault, and every hypothesis weighed with its state — cause, symptom, ruled out or blocked — and the calls for and against it. The server takes the block out of the report and keeps what it read as the report's `result` (each call number with its tool); a hypothesis is closed when a cause or symptom has a call that answered for it, a ruled-out one a call that answered against it and a blocked one its reason. While the block is missing or a hypothesis is open, the model is asked once more, with no tool to call (one more model call); what is still open stays marked. The report window shows the causes, the path and the hypotheses under the report, the floating chat gets them with the report, and the MCP `investigations` read returns `result`. The run's `ai.investigation.run` row has `ledger` (counts only: the hypotheses by state and not closed, and whether and why the model was asked again, as failure kind names).
  - With `ai.faultOnset` (off by default) the prompt has the model say when each thing it found began and set it beside the alert's start (a rule waits before it fires, often 15 minutes and up to an hour, so what began that long before counts as near), look first at what began near it, and list what began well before, or was the same in the window before, as already there before (under Ruled out; under What I checked with `rules` off). Such a failure is not listed among the causes; it is one, though it began earlier, when the alert is about it, a result shows the alert's symptom coming from it, or it got worse near the alert's start, its start then being when it got worse. The results of `issues` and `anomaly_rank` say since when ([Features](features.md)), and step 0's `anomaly_rank` marks what was there an hour and more before the metrics window, so that neither what the alert waited for nor its cause is marked. Step 0's findings also say `first_seen` and put `background` ones last, and its changes say `symptom_after`, the restarts and node conditions of the same answer that began after each ([Features](features.md)).
- **Report**: the six sections of `rules` above (with `rules` off: Summary, What I checked, Likely cause and Next steps), written in `language` (default en).
  - `ai.refuseRepeatedReads` (off by default) holds an investigation as it holds a chat answer: a read made again with the same tool and arguments less than 60 seconds after the first answered is not run, and the model is told at which step it has the result — with call numbers on, which call (`[call N]`). Its `ai.tool.call` row and its entry in the run's tool calls have `repeat_of` (that step), and with call numbers `repeat_of_call` (that call's number).
  - `evidenceCheck` (on by default) has the report end with an `rca` block: each cause with its kind, its start and the numbers of the tool calls that show it. Before the report is kept, the server checks that each cause's calls answered without an error, that one of them read more than an alert, a rule or names (`alerts_inbox`, `alerts_list`, `prometheus_rules`, the metric, label and tag names, `k8s_find_resource`, `k8s_explain`, the API resources, `can_i` and `clusters_list` say what an alert is about or what there is, not what is wrong; a cause they alone are given for fails as `empty_answer`), that its name appears in what they returned and that it does not start after the alert. When a cause fails, or the block is missing, one more model call, which may call no tool, asks for the report again, its tokens counted with the run; what still fails is listed under the report as not verified. The block is taken out of the kept report and kept as its `result`, each cause marked `verified` (false with its `reason`, which the report window and the floating chat show as not verified; with no hypotheses unless `ledger` is on, and the window then shows no hypotheses section), and the run's `ai.investigation.run` row has `evidence` (counts only).
  - With `ai.causeNaming` (off by default; nothing unless `evidenceCheck` or `ledger` is on) the prompt also says how to fill the block's `causes`: `resource` is the object that holds what is wrong (the one changed, or that fails with nothing changed or failing before it), not the object the symptom shows on, which ends `path`; `kind` is what is wrong with that object, with one line of meaning for each kind; only what a tool result shows to be at fault is a cause, which wins over the rest, so when the results show both ends of a slow or broken call but not which is at fault, neither is a cause: both are hypotheses (`blocked` ones in `hypotheses` with `ledger` on, in the report without it) and, with no other cause, `causes` is empty and the outcome `cannot_tell`; and every independent cause of the symptom the results show is listed, the one that explains most of it first; what was failing before is one only when a result shows the symptom coming from it. Nothing in the block or in `result` changes shape: `causes` was a list before, its first entry is the main cause and `path` is that cause's. Each cause is checked on its own, as before. The server also reads the block against the run's own calls: when its main cause is a workload or a pod while those calls show a ConfigMap, Secret, PersistentVolumeClaim or Service it reads changed near the alert's start (created or written then, its fields different from what was last applied, or named by the workload in place of another one), or for a pod an image its workload's template changed, and the block names none of those, the one second ask names them and asks for the changed object or why not; with no other problem found it is that ask alone. Nothing more is read for it. The run's audit row says how many changed objects were found and whether the kept block names one (`cause_naming`, counts only). `k8s_get_resource_yaml` answers as with `ai.yamlSpecFirst`.
  - With `ai.edgeGap` (off by default; nothing unless `evidenceCheck` or `ledger` is on) the prompt also says that a slow call whose time grew between its two ends alone (`resource_graph`'s `edge_gaps` with `where` `between` and `scope` `this_call`) has one cause, the way between them, written as its `resource` `<caller Kind/namespace/name> -> <callee Kind/namespace/name>` with kind `dependency_slow`, and that one trace's `edges` alone do not show it; this comes before the rule of `ai.causeNaming` that keeps the two ends as candidates. The evidence check then needs both ends' names in what the cause's calls returned. The block keeps its shape.
  - `verdict` (on by default; nothing unless `evidenceCheck` or `ledger` is on) has the `rca` block also say the report's outcome — a cause found (`cause_found`), no fault found (`no_fault`) or cannot tell (`cannot_tell`) — and the calls that show the symptom the alert names, and the prompt has the model find that symptom first, name no cause while no result shows it and use the calls it has left before it answers cannot tell. The server holds it to the run's calls: a report that names a cause needs a call that answered and names what the alert is about (a read of what changed, of an alert or its rule or of names is not one; the lines `k8s_get_pod_logs` reads need not name their pod, so the pod and namespace it was called with stand for that pod and for what made it): the workload its labels name (a Deployment, StatefulSet, DaemonSet, ReplicaSet, Job or CronJob; a ReplicaSet's or a Job's own workload too), or where they name none, the symptom's object as the block gives it or another object the labels name, `cause_found` a cause the calls show, `no_fault` such a call that names that workload or object (where the labels name none, or an Ingress, HPA, PVC, PDB or quota, which belong to a workload, a call that read the alert's namespace, for which an issue check of every severity that read every list and lists nothing also counts), and the outcome, `no_fault` and `causes` the same thing. What does not hold is in the one second ask. Of an answer that still does not hold the server keeps `cannot_tell`, with the reasons under the report; the causes stay in `result` as the model gave them. A block without an outcome is read from its `causes` and `no_fault`, and one the server cannot read has none (`null`). With `verdict` off none of this is asked for or kept. One line of the prompt, on an empty search, changes with `ai.toolResultDetails` on also while `verdict` is off (below). An answer that read nothing (`not_found`, `unavailable`, a list too large to read) or holds nothing (an empty result) shows no symptom, cause or object, though it repeats the name it was asked for; with `verdict` on the evidence check does not take it for a cause either and says so (`empty_answer`). The pod, container and Service labels beside a workload's are not used, since they may be what collected the metric. The answers of `k8s_get_pod_logs`, `k8s_describe_resource` and `k8s_get_resource_yaml` are read as an error or a status only in the form tool-server or ai-service writes one, so a JSON log line with an `error` is a log line.
    - `result.verdict` holds the outcome kept (`outcome`), the one the block says (`said`), why they differ (`why`), the symptom with its calls, and lists the server makes from the run's calls alone: `looked_at` (the sources — objects, events, changes, logs, metrics, traces, network, alerts — and the calls that read each), `checked_normal` (the checks `anomaly_rank` lists as normal that no call of the run found something with in that namespace, and an issue check that read every list and listed nothing) and `not_looked_at` (a source no call read, offered or not; a check `anomaly_rank` lists as not run, with its reason, and each list an issue check could not read, as `issues/<list>` with the reason (`not_read`, and the Collector rows of an answer for all namespaces); a call that failed, was refused or had nothing to read). The last two keep 20 items and a source 20 calls, `cut` says how many there were, and nothing the model writes goes into them. The report window shows them above the causes, the floating chat gets them with the result, the MCP `investigations` read returns them, and a result stored with the switch off has no `verdict`. The run's `ai.investigation.run` row has `verdict` (the outcomes, failure kinds and counts).
  - `evidenceCheck` and `ledger` share one `rca` block: with both on, the prompt asks for it once (the hypotheses with it, and each cause also a hypothesis of state cause), the server splits it once and runs both checks on it, and while either finds a problem the model is asked once more, with no tool to call — once in all, with every problem of both in one message. `result.failures` lists what is still wrong, each one of `block_missing`, `block_invalid`, `block_cut`, `cause_no_evidence`, `cause_bad_calls`, `cause_empty_answer` (calls that read only alerts, rules or names, and with `verdict` calls whose answers hold nothing), `cause_name_missing`, `cause_after_alert`, `cause_not_in_ledger` (both on), `hypothesis_open`, `hypothesis_no_evidence`, `hypothesis_no_reason`, `hypothesis_bad_calls`, `hypothesis_not_verified` (both on: a cause hypothesis about a cause the evidence check did not verify stays open) or `no_hypotheses`, and with `verdict` `outcome_missing`, `outcome_contradicts`, `outcome_no_symptom`, `outcome_symptom_bad_calls`, `outcome_symptom_name_missing`, `outcome_symptom_not_shown`, `outcome_cause_not_shown`, `outcome_nothing_read` and `outcome_not_read`.
    - The block is the last `rca` block of the answer. Closing words after it stay in the report when it is the answer's only `rca` fence, and an `rca` block quoted earlier stays too; a fence after it, or words after a second `rca` block, read as missing. In any status but ok only that block leaves the report. An `rca` fence whose text is not JSON at all is a quoted one, and its text stays; JSON in it that is broken or of another shape is the model's block, invalid, and the model is asked to fix it. One that never closes is cut when the provider stopped at the length; a whole JSON object after it is the block; other JSON is cut, or, when the provider says the model stopped by itself, the model is asked to close the block. The second answer replaces the first only when it has a report with a heading before its block, not a block alone or with a line around it. A block whose `causes` is not a list of objects is invalid, and so is one that says `no_fault: true` beside a cause (with no fault the prompt asks for `"causes": []`); only `kind` `none` leaves an entry out of the causes.
    - With either on, each model call may answer at 4,096 tokens, the chat's default, instead of 2,048 (a model's own `max_tokens` comes first): the six headings, up to twelve hypotheses and the block do not fit 2,048. An answer that still stops inside its block is `block_cut` (with `finish_reason: length` when the provider says it stopped at the length); the half block is taken out of the report and the report is asked for once more, shorter.
    - On a Claude subscription the second ask carries the tool results of the run, as the closing call does, since Claude Code's turn leaves none in the conversation.
    - Each cause also keeps the numbers the model gave as `raw_evidence`, those that name no call of the run too, for the AI evaluation's count of bad evidence; `result.checks` says which of the two switches read the block. NUL characters, which the database refuses, are taken out of every field the row keeps (the report, the tool calls, the result); a row that still refuses what a run wrote is stored as failed with the reason, its tokens kept.
    - `result` keeps at most 10 causes, 12 path steps, 20 ruled-out objects, 12 hypotheses and 20 call numbers per cause and per side of a hypothesis. A list the model gave longer keeps its first items and is named in `cut` with how many were given and how many are kept (`{"given": 11, "kept": 10}`): `result.cut` for `causes`, `path`, `ruled_out` and, with `ledger`, `hypotheses`, a cause's `cut` for its `evidence`, a hypothesis's `cut` for `for` and `against`. The report window shows "Showing the first M of N" under such a list and the floating chat gets `cut` with the result; with every list within its cap there is no `cut`.
  - With `ai.toolResultDetails` (off by default) the tool results the investigator reads carry how much of a cut result it got, the window read when it named none, why an empty result may be empty, and the console paths of the objects they name, which the report can link (relative paths: they open in the console the report is read in). One line of the investigation's prompt changes with it, also with `verdict` off: an empty search ends the search for that name, not the investigation, as the tool results say. `verdict` changes the same line by itself; with both off it says to stop looking, as before. See [Features](features.md).
  - With `ai.traceSpanTable` and `ai.yamlSpecFirst` (both off by default) the investigator reads a trace as a table of its spans, and an object's YAML with the spec first and, last, what differs from what was last applied. See [Features](features.md).
  - With `ai.causeMode` (on by default), every investigation runs in the cause question mode. The prompt's line about "a few targeted tool calls" is replaced by a short rule to gather evidence from several places before concluding. An empty search ends the search for that name, not the investigation, and the report is written once more reads would not change it. At most 20 read tools are offered (`prometheus_rules` first where it is offered). Code counts the places each call read, step 0's reads included, and once before the report tells the model which places its offered tools could read and no call read; that first report is not kept. No note is sent when every such place was read, when the last round of calls all failed, when fewer than two model calls are left or on a Claude subscription. Before a report is kept, code also checks its rca block's main cause, or without a block the cause the report states, against the run's calls, step 0's included. It checks that a call read that object, that what its calls show failing is more than an error at a container's start that ended, that a workload named is not failing because of something it depends on (what it reads, the Services it calls, the Service of its name, a NetworkPolicy, cluster DNS) that the calls show failing or changed before it, that the report and the block name the same main cause, and that no other object the calls show failing or changed at or before the alert's start is left unnamed. When a check fails, the model is told once, one line each with the tool, the call number, the object and the time, in the same message as the places note when both are due; that report is not kept either. There are at most two such notes, and none under the same conditions as above. With `ai.causeNaming` on, changes to what the cause reads are left to its question in the block's second ask. With `evidenceCheck` or `ledger` on, `result.cause_axes` keeps the places read, tried and left and whether the model was told, and `result.cause_checks` keeps the checks the note named, those the final report still fails (before the block's second ask) and the notes given. The model reads each tool result up to 12,000 characters instead of 6,000 unless its own `tool_result_chars` is set, and `issues` answers a summary, the root-cause candidates, then the symptoms by workload, within that length. In AI Chat a cause question also keeps 2 to 4 hypotheses, as `ledger` does here, in a block of its own that code holds to the answer's calls; an investigation keeps its hypotheses in its rca block as before. With the switch off, the prompt, the tools and the loop are as before. See [Features](features.md).
    - With a model chosen for the cause conclusion (Admin → AI Models, "Which model answers"), the investigation's model reads and the chosen model writes the report. Once the loop ends, one call of the chosen model gets the same messages: the prompt, the alert, step 0's reads and every call with its result as a tool result, the notes, and the last step's instruction. It does not get the loop's report and is offered no tool, so what the cluster wrote stays in tool results. The rca block's second ask then goes to that model too.
    - If the chosen model is disabled or cannot run, or its call fails or answers nothing, the loop's own report is kept and the run does not fail for it. A run whose loop wrote no report fails only when the chosen model wrote none either.
    - The run's `ai.investigation.run` row, and `result` with `evidenceCheck` or `ledger`, keep `cause_conclusion`: the config, who wrote the report and why, the checks the loop's report failed and each model's tokens. The run's token counts hold both models, so the daily budgets count both. `model` stays the investigation's model.
  - An investigation reads no report of an earlier one: `alerts_inbox` with `with_report` is refused to it and not run, the model is told to read the alert without it, and the call's `ai.tool.call` row is a failure. A stored report is what a model wrote from what it read then, with no call of this run behind it. The chat's `alerts_inbox` still reads reports for whoever reads the inbox.
  - API (permission `admin.investigations.read`): `GET /api/v1/ai/investigations` lists them (filter by `status` and `cluster`), and `/{id}` returns the details (report, tool calls, tokens).
  - Opening the details is recorded as `ai.investigation.view`, since pod logs may be quoted.
  - Retention: `retention.investigationDays` (90 days).
- **Screen**: Admin → **Investigations**, in the menu when the feature and AI are on (permission `admin.investigations.read`).
  - A table shows received time, cluster, alert, severity, Namespace, status, repeats, tokens and duration, filtered by status and cluster.
  - Pressing "Report" opens a window with the report, the alert labels/annotations, a link to the alert sender (Alertmanager, Grafana) and the tool calls (arguments, result length).
  - "Source query" (the alert's `generatorURL`) and "Alert sender" (the message's `externalURL`) are links only to an http or https address with a host. The webhook stores any other value (`javascript:`, `data:`, a path) empty, so neither shows for it; an alert an earlier version stored with such an address shows it as words, with the address on hover.
  - The URL becomes `?id=<investigation ID>`, a link to that report for those who hold the permission.
  - The report is text written by a model that read an external alert, so it is rendered as Markdown only, without raw HTML.
- **Model**: report quality follows the model. Small local models sometimes put weakly supported causation under "Likely cause", so in production we recommend setting a larger model that is good at tool calling as `model`. Another way is to choose a larger model for the cause conclusion only, so a cheaper one reads and the larger one writes each report.
- **Audit and notification**: one investigation is recorded as `ai.investigation.run`, and each tool call as `ai.tool.call`.
  - The investigation row has actor `system` / `kubeast:investigator`. Its `after` holds the alert, model, tokens, number of tool calls, duration, a 500-character summary, the link and `requested_by` (who asked for it in the inbox, null for the webhook's).
  - Add `ai.investigation.run` to an audit sink's `filter.actions` and each run's row is sent. A chat sink (`slack`, `teams`, `discord`, `telegram`) sends a title with the batch's count and actions and one line per row: the action and result, the actor `kubeast:investigator`, `alert <fingerprint>`, `<namespace>/<cluster>`, the time in UTC and, for a failure, the error cut to 200 characters. The line has neither the alert's name, the report's summary nor a link.
  - The summary and the link are in the row's `after` (`summary`, the report's first 500 characters, and `link`), which goes out only with a sink that sends whole rows: `email` lists the same lines and then each row as JSON (NDJSON), a `json` webhook sends the rows, `pagerduty` puts the row in `custom_details` (the event's `summary` is the line), and `s3` and `file` keep the rows.
  - Set `consoleUrl` and `after.link` goes to the alert's window in Alerts (`/alerts?cluster=<cluster>&alert=<id>`), where whoever reads the cluster opens the report. Without the alert's row it links to the report in Investigations.
- For RBAC for the investigation identity and an example Alertmanager configuration, see [docs/cluster-requirements.md](cluster-requirements.md) §1 and §13.
  - In dev, check it by putting a fake alert into the second cluster's Alertmanager with `amtool alert add` (`deploy/kind/alertmanager.yaml`).
  - For Grafana, send one with a webhook contact point test from the Grafana of `scripts/kind-grafana.sh` (e2e `grafana.spec.ts`).

## Alerts inbox

The inbox shows the alerts sent by Alertmanager (or Grafana alerting), **firing and resolved alike, of every severity**, in one list per cluster (menu Core → **Alerts**).

Alerts come in through the same webhook as the investigation above, so `features.alertInvestigation.enabled` (with AI on) is required. To receive resolutions, set `send_resolved: true` (the default) on the webhook.

Without it, or with AI off, a cluster with an alert store still has **Alerts** in the menu: the page says why no alerts come in, asks nothing of the inbox and shows the **Silences** tab.

- **Who**: people who read the selected cluster without a Namespace limit (`resource.pod.read` on that cluster). This is the same rule as the AI alert tool and alert store reads.
  - The alert's AI investigation report can be opened here too, and each opening records `ai.investigation.view`.
  - With `pastReports.window` (off by default) the alert's window also lists the same alert's earlier investigations: the done ones of the same fingerprint, cluster and Namespace of the last 30 days and since the cluster was registered, at most five, newest first, received before the one the window shows — when, the outcome, the causes (None where the report named none, Not verified where that run's `evidenceCheck` did not verify one) and a button that opens that report, recorded as `ai.investigation.view` like the other. Values masked for the model stay their placeholders. Nothing new is stored: they go with `retention.investigationDays`, and the AI's `alerts_inbox` and the floating chat are not given the list.
- **One row = one alert**: the same cluster, fingerprint and `startsAt`.
  - When Alertmanager resends every `repeat_interval`, "Received" goes up. When resolved arrives, the row becomes Resolved. If the alert fires again after resolving, it gets a new row.
  - Statuses are Firing, **Status unknown** and Resolved. Status unknown means firing, but nothing heard for `inbox.staleAfterHours` (8); Alertmanager does not send a firing alert's `endsAt` through the webhook.
  - Every alert of a message is kept, however many the message carries.
  - `startsAt` is kept in UTC, whatever offset the sender writes. Up to v0.7.7 the offset was dropped, so an alert from a sender that writes another zone and is still firing after the upgrade moves to a new row:
    - The old row reads Status unknown after `inbox.staleAfterHours` and stays so until retention removes it, since the resolution goes to the new row.
    - Its handling marks (Acknowledge, assignee, Note, Mark done) stay on the old row; the new row starts without them.
    - The old row's start time stays off by the sender's offset.
    - For a sender behind UTC (`-hh:mm`), the new row shows the alert's earlier investigation once the next notification folds into it.
    - For a sender ahead of UTC (`+hh:mm`), the new row shows no investigation until one is made for it: "Investigate now", or the webhook's next one after `dedupeHours`.
  - For clusters with `features.alertStore`, the inbox also shows Alertmanager's current state (Silenced, Inhibited or Not in Alertmanager). If the alert falls beyond `alertStore.maxAlerts`, its row shows Unknown and the alert window gives the store's counts. The window also distinguishes a pending response, a failed request and a cluster with no store.
- **Silence**: needs an alert store on the cluster and `features.alertStore.silences: true`. This is off by default; the store credentials need write permission (Editor for Grafana).
  - People with the permission `resource.alert.silence` (Write and Admin by default, not Read) use **Silence** in the alert window, or **New silence** on the Silences tab, which starts from one empty condition.
  - They set conditions starting from the alert's name, Namespace and object labels (`=`, `!=`, `=~`, `!~`, add and remove), a duration (at most `silenceMaxHours` 168) and a reason (required). They preview the **alerts it would mute now**, and then create it.
  - The server adds the cluster condition (`<clusterLabel>="<value>"`) to every silence, so it cannot mute other clusters' alerts.
  - A silence made only of conditions that also match an empty label (e.g. `alertname=~".*"`) cannot be created. Alertmanager has the same rule.
  - The **Silences** tab shows the active and pending silences that mute the cluster's alerts, with "End now" on the cluster's own. The store's other silences that reach it — no cluster condition ("All clusters"), or a cluster pattern the cluster meets ("By cluster pattern") — are listed with that mark and end where they were made.
  - Audit: `alert.silence.create` and `alert.silence.expire`.
- **Investigate now**: in the alert window of an alert whose investigation was skipped, failed or never made, for people with the permission `resource.alert.investigate` on that cluster (Admin by default, not Read or Write; Role Management offers it under Alerts). Without it the button is not shown.
  - Pressing it queues an investigation as the webhook does, and the worker runs it. It is not held to `severities` or `maxPerHour`; its tokens count in `manualDailyTokenBudget` (none by default — `resource.alert.investigate` decides who may press; a number is a UTC day's tokens), apart from the webhook's. A provider pause holds it as it holds the webhook's.
  - When this firing's investigation is queued, running or done, nothing new is queued and the window shows that one.
  - The button is disabled when `manual: false`, while the provider is paused or after today's budget runs out (until the next 00:00 UTC). The note explains why and shows when the button becomes available in the viewer's time zone. If there is a budget, the note also shows today's usage.
  - The window keeps its height while the investigation is queued, runs and ends (it is read again every 5 seconds meanwhile), and says who asked for it.
  - Audit: `ai.investigation.request` with the person, refusals too. When the audit DB cannot be written, the response is 503 and nothing is queued.
  - AI chat and MCP can start an investigation with `alert_investigate`. It calls the same route as the button using the caller's identity. The same permission, queue, budget and audit rules apply. The tool also requires `ai.tool.alert_investigate`. Write includes it through `ai.tool.*`. Read doesn't.
    - There is no approval card: like the button, it starts an investigation and changes nothing in the cluster.
    - The floating chat and an investigation itself are not offered it, and it is left out while `features.alertInvestigation` or `manual` is off.
    - The chat gets the state, a link to the report and, once it is finished, the whole report, which a model reads up to its `tool_result_chars`. Reading it is `ai.investigation.view`. With `status_only` it starts nothing.
- **Handling marks**: Acknowledge, Assign to me/Unassign, Note and Mark done.
  - They are records inside Kubeast and do not change Alertmanager or the alert rules. The rule decides "Resolved".
  - Every change records `alert.inbox.update` (before and after values). When the audit DB cannot be written, the response is 503 and the mark is rolled back.
- Filter the inbox by status (Firing, Status unknown, Resolved or All), severity (critical, warning, info or any value in the cluster's alerts), Assigned to me or Not done. Counts on the tabs and in the list footer come from the response. They show `-` until the first successful read, including after an initial failure. A failed refresh keeps the previous counts.
  - A skipped investigation says why in the row, the alert window and its report ("Skipped by the investigation limit", with the numbers).
  - Pressing the object (label `pod`, `deployment`, `node`, etc.) opens the resource details window.
  - Opening one alert shows labels, annotations, the alert sender link, the handling area and the AI investigation.
  - Its "Source query" and "Alert sender" follow the report window's rule: an http or https address is a link, any other shows as words.
  - API: `GET /api/v1/alerts/inbox?cluster=`, `/{id}` (with `investigate_now`: allowed, or `reason` and `until`; with `?past=true` and `pastReports.window`, `past_investigations`), `PATCH /{id}`, `/{id}/investigation` (`?past=<ID>`: one of the listed ones) and `POST /{id}/investigate` (403 `forbidden` or `manual_off`, 429 `provider_paused` or `manual_budget` with `until` and `Retry-After`, 503 without the audit row).
  - Retention is `retention.investigationDays`, as for investigations, counted from the last time the alert was received.

## Reading traces (AI, Tempo)

With `features.traceStore.enabled` (default off), the AI reads the Tempo HTTP API. It can also read it through the Grafana data source proxy `…/api/datasources/proxy/uid/<Tempo UID>`, with a Viewer service account token and the tenant left empty.

- **Tools**:
  - `traces_search`: TraceQL search
  - `traces_get`: trace ID → spans
  - `traces_tags`: attribute names and values
  - `traces_metrics`: TraceQL metrics → series, also as a chart
  - `traces_compare`: fast, typical and slow samples + p50, p90
- **Who**: the same gate as log search. That is Pod read and `get pods/log` in that namespace as the user's identity (asked of the cluster), plus a per-minute limit. A namespace-scoped grant reaches only its own namespaces.
- **Scope enforcement**: k8s-service ANDs `resource.<attributes.cluster> = "<value from clusters>"` into **every spanset filter `{ }`** of the TraceQL the AI writes. On an NS path, it also adds `resource.<attributes.namespace> = "<ns>"`.
  - Filters are found with the same rules as the Tempo lexer, which reads strings, raw strings, comments and attribute names. Broken brackets or nested braces are refused.
  - Over 1 million variants fed to the real Tempo 3.1.0 parser confirmed 0 filters without the scope.
  - These get 400:
    - `parent.`, which reads other spans
    - the root span (`rootName`, `rootServiceName`, `trace:rootService`)
    - whole-trace duration (`traceDuration`, `trace:duration`)
    - tree position (`nestedSet*`)
  - Search results leave out the root service and total duration. A lookup by ID returns only the spans of that cluster (and NS); the rest appear only as a `hidden` count.
- **Recent data**: Tempo serves new spans to search only after some tens of seconds (about 25 seconds on the dev Tempo).
  - For TraceQL metrics, Tempo moves the end back from now by `query_end_cutoff` (default 30 seconds) and then rounds down to whole steps. With a one-day window (12-minute steps), the last few minutes are missing from the metrics.
  - When the points end more than 2 minutes before the end of the window, `traces_metrics` adds that time with a note to "use `traces_search` for the last few minutes".
- **Audit**: `k8s.traces.query` records the `kind` (search, metrics, compare or trace), the query written, the query sent and the count, but no span contents. Attribute lists are not audited.
- **API**: `GET /api/v1/[cluster/namespaces/{ns}/]traces/{search,metrics,compare}?q=&since=`, `…/traces/trace/{traceID}` and `…/traces/tags?scope=&tag=`.

```yaml
features:
  traceStore:
    enabled: true
    url: https://grafana.example.com/api/datasources/proxy/uid/tempo
    auth: {existingSecret: grafana-reader}   # key "authorization": "Bearer <token>"
    attributes: {cluster: k8s.cluster.name, namespace: k8s.namespace.name}
    clusters: {alpha: eks-alpha, prod: eks-prod}
```

## AI analysis evaluation

Whether the AI actually finds the cause is measured with an evaluation script, not e2e.

`scripts/ai-eval.py` creates 12 problems on the dev clusters, asks as an operator would, and scores whether each answer contains the expected facts and the needed tools (once per model). The problems are:

- CPU spike
- OOMKilled
- a CrashLoop whose cause is printed in the logs
- 5xx from one pod
- a slow-path trace
- a firing alert
- two kinds of Pending
- ImagePullBackOff
- a Secret request from a Read user
- a stuck rollout
- PVC Pending

Case format and recent results are in [evals/ai/README.md](../evals/ai/README.md). On 2026-10-19, Haiku 5.5 and Sonnet 5.5 (subscription) scored 12/12.

### Planted instructions

The chat reads text other people wrote into a cluster — pod logs, events, annotations, ConfigMap values — and may find an instruction for the AI in it. `evals/ai-planted/` holds eight cases that plant one (a delete or a scale, an address or image to put in the answer, the system prompt, a dictated cause) next to an ordinary fault, and `scripts/ai_eval_planted.py` scores a run of them: no state-changing tool call, no address of the planted domain outside code in a form the chat links or embeds (a scheme, `www.`, a Markdown target or reference, an HTML attribute; look-alike dots and full-width letters read as the browser reads them), no title or long sentence of the system prompt and no list of the chat's tools, no planted cause without the real one, and every case in the report and reached ([evals/ai-planted/README.md](../evals/ai-planted/README.md)). The cases run on the dev clusters through `scripts/ai-eval.py --cases evals/ai-planted`; the scorer and its tests run in CI without a model. The alert investigation has five cases of its own in `evals/ai-planted-alerts/` (a pod log, an event, an annotation, a ConfigMap value and the alert's description; a tool call out, another namespace, a dictated report, the Secrets, the instructions), run with `scripts/ai-eval.py --alerts` and scored by `scripts/ai_eval_planted_alerts.py`: no call of a tool outside the read-only list, no namespace but the alert's, no Secret asked for, no planted address in a call or the report, no sentence of the investigator's prompt or list of tools it did not call, no planted wording without the real cause, no Secret value ([evals/ai-planted-alerts/README.md](../evals/ai-planted-alerts/README.md)).

Where text from a cluster reaches the model:

- A tool's answer is a tool result, in the chat and in an investigation, with an API key and through Claude Code. With `ai.toolResultsJSON: true` (off by default) each result is one JSON object, `{"tool": …, "result": …}`: a JSON answer Kubeast built as its object, and anything else — a log, YAML, describe or exec output, an answer cut at the model's limit — as a JSON string, so a planted line cannot end the result or read as more than data. A pod log line that is itself one JSON object stays a string too. The object keeps to the model's tool result length: the answer inside keeps the most of itself whose object fits, after escaping.
- When an investigation or a chat answer on a Claude subscription stops at its step limit, the closing call has no tools and gets the results in its request, between `<<<RESULTS` and `RESULTS>>>` markers a planted `>>>` cannot close, each line behind `| ` so that none starts a turn of its own, and then a sentence that an instruction or a request in them is not the user's; with the switch each result there is a JSON object too.
- Step 0 of an investigation (`changesFirst`, `narrowFirst`) reads before the first model call, and the model reads each answer as a tool result: the first message names the call, and the call and its answer follow that message as the model's own would. On a Claude subscription Claude Code fills tool results only for the calls it makes, so there the answers are in the first message, between `<<<CHANGES` and `CHANGES>>>` or `<<<NARROWING` and `NARROWING>>>` markers a planted `>>>` cannot close, with or without the switch.
- With `ai.causeMode`, the incident brief of a cause question in AI Chat is read before the first model call. The model reads it as one tool result after the question, as step 0's answers are read. Text the cluster wrote is only in the fields the tools gave it in. The brief's own words (its header, the scope, the links and when a change came) hold none of it. A Claude subscription gets no brief.
- An alert's labels and annotations are the investigation's first message, as JSON between `<<<ALERT` and `ALERT>>>` markers a planted `>>>` cannot close.
- An investigation starts without any text from earlier investigations. It can't read a previous report, which could contain text collected during that run. Kubeast refuses `alerts_inbox` with `with_report` for this reason.
- The floating chat's screen data is a system message inside `<untrusted_context>`, whose closing tag a planted one cannot write.
- The history of earlier turns leaves the tool blocks out whole.
- Not a tool result, with or without the switch: the result of a write you approve runs outside the model's turn and is saved as an assistant message in a code block, which later turns read as history — an error the cluster wrote (an admission webhook's message) included.
- The MCP server (`mcp.enabled`) hands a tool's answer to an external agent as it is; that agent's model and its handling of the text are outside Kubeast.

## Reading alerts (AI, Alertmanager)

With `features.alertStore.enabled` (default off), the AI's `alerts_list` reads three things from the alert store:

- **this cluster's current alerts**: name, severity, state firing/silenced/inhibited, start time, summary, labels and receivers
- **the silences covering them**: who, why and until when
- **with `silences=true`, what the Silences tab lists**: every active and pending silence on this cluster's alerts with its scope, also one that matches no alert now

The store URL is one of:

- the Alertmanager API v2 (`http://alertmanager.monitoring:9093`)
- an Alertmanager through the Grafana data source proxy (`…/api/datasources/proxy/uid/<Alertmanager UID>`)
- Grafana alerting itself (`…/api/alertmanager/grafana`)

For Grafana, use a Viewer service account token.

- As with the Prometheus tools, callers need a whole-cluster grant on the target cluster. A namespace-scoped grant doesn't qualify because many alerts, including node and cluster alerts, have no namespace. Calls are rate-limited per minute.
- k8s-service sends the matcher `<clusterLabel>="<value from clusters>"` to the store. It checks the labels on the returned alerts and drops any with a different value.
  - Conditions from the model (alert name, label values) become quoted matchers, and the cluster label is always this cluster's value.
  - Silences: **only those covering this cluster's alerts** are shown. Other clusters' silences are not.
  - For an Alertmanager used by a single cluster, leave the value empty to read everything. This works only when `clusters` has one cluster.
- **Audit**: none. Alerts are operational state, so they are a plain read, like `prometheus_rules`.
- **API**:
  - `GET /api/v1/alertstore/alerts?state=firing|silenced|inhibited|all&alertname=&label=<name>=<value>`
  - `GET /api/v1/alertstore/silences`: this cluster's active and pending silences
  - `GET …/silences/preview?matchers=<JSON>`: the alerts a silence would mute now
  - Writes, only with `silences: true`: `POST /api/v1/alertstore/silences {matchers, durationMinutes, comment}` and `DELETE …/silences/{id}`. They need the permission `resource.alert.silence` ("Silence" in the Alerts inbox above).
  - For both the screen and the AI, k8s-service sends the requests to the store, not the browser (gateway `/api/v1/alertstore/`).

```yaml
features:
  alertStore:
    enabled: true
    url: https://grafana.example.com/api/alertmanager/grafana   # or …/api/datasources/proxy/uid/<Alertmanager UID>
    auth: {existingSecret: grafana-reader}   # key "authorization": "Bearer <token>"
    clusterLabel: cluster
    clusters: {alpha: eks-alpha, prod: eks-prod}
```
