**English** | [한국어](ko/security-audit.md)

# Security and audit

## Sign-in

Password sign-in checks one factor, the password. Kubeast does not offer a second factor (one-time codes, passkeys) for it. Where a second factor is required, sign people in through your identity provider ([OIDC](oidc.md)) and set `auth.passwordLogin` to `admin-only` or `off` ([OIDC](oidc.md#2-common-steps), step 6). Kubeast does not read which factors the provider used (`acr`, `amr`): the provider's policy decides.

The sign-in and refresh answers carry no token in their body. The session token travels only in the `HttpOnly` cookie. Scripts and CI use an API key (below). A script that signs in with a password can instead read the token from the sign-in answer's `Set-Cookie` header: the `kubeast.token` cookie, or the cookie `AUTH_COOKIE_NAME` names on an install that sets it on auth-service.

## API keys (automation)

An API key is a long-lived credential that scripts and CI use instead of a human sign-in. To issue one, open Settings → API keys and set:

- a name
- an expiry (default 30 days, capped by the chart's `auth.apiKeys.maxDays`)
- clusters
- a role ceiling (default Read)

The key's value (`kbk_…`) is shown only once.

The key does not call the API itself. It is exchanged for a short-lived access token. The token carries the permissions the issuer holds at that moment, cut down to the key's scope, so it cannot do more than the issuer.

On each cluster the token keeps the role of the issuer's grant there. The ceiling lowers a built-in role, never raises it. A custom role keeps its name, with its permissions cut down to the ceiling. Only a global admin, who holds every cluster, takes the ceiling's name.

An access token from a key does not manage the account. Issuing or revoking a key, changing the password and cancelling an access request need a signed-in session; the token gets 403 and the attempt is recorded as a failure. It can file an access request (the MCP tool `request_access`), which an admin decides. It does not manage AI models either: that takes `admin.ai_models.*` in the global permissions, which a key's token never carries, whatever its owner's role is called.

Once the key is revoked or expires, the next exchange is refused. Tokens already obtained with that key are refused within the services' token check interval (30 seconds). Only the owner can issue a key, but an admin can revoke someone else's key from the user details.

```bash
TOKEN=$(curl -s -X POST https://console.example.com/api/v1/auth/token \
  -H "Authorization: Bearer $KUBEAST_API_KEY" | jq -r .access_token)     # exchange again after expires_in seconds
curl -s "https://console.example.com/api/v1/cluster/overview?cluster=prod" \
  -H "Authorization: Bearer $TOKEN" -H "X-Cluster-Name: prod"
```

Without `?cluster=`, the request goes to the registry's default cluster (the self cluster, or else the first one registered), and permissions are checked against that cluster. `GET /api/v1/cluster/current` (`{"id": "…"}`) tells which cluster it is.

To turn it off, set `auth.apiKeys.enabled: false` (`API_KEYS_ENABLED` in compose). Issuing, revoking and exchanging keys are recorded in the audit log.

`GET /api/v1/auth/me` answers a key's token with that key's reach: its clusters, role ceiling and namespaces, not its owner's other grants.

## Sign-in limits and sessions

Sign-in has two limits. Single sign-on's own limits are the identity provider's.

- The gateway takes 10 requests a second, with a burst of 20, from each client address on the sign-in routes (`login`, `register`, `oidc/login` and the API key exchange `token` under `/api/v1/auth/`) and answers 429 past that. Each gateway pod counts on its own. Behind an Ingress or a load balancer, list their addresses in `gateway.trustedProxies`, or every client counts as the proxy's one address.
- Five wrong passwords for one account, each within 15 minutes of the one before, lock its password sign-in for 15 minutes (auth-service's `LOGIN_MAX_FAILURES` and `LOGIN_LOCKOUT_MINUTES`; the chart has no value for them). While it is locked the right password is refused too, and tries do not make the lock longer. A locked account, a wrong password and an unknown address get the same 401, and an unknown address takes the same hashing time. The audit log records `user.login.failed` with the reason, and `user.login.locked`.
- The lock ends by itself after 15 minutes. A successful sign-in clears the count, and an admin's **Unlock** in Admin → User Management or a password reset ends the lock at once.

Someone who knows an account's address can keep its password sign-in locked by sending five wrong passwords every 15 minutes. They cannot tell that it is locked, and the lock does not touch the account's single sign-on, its API keys or its open sessions. Where that matters, set `auth.passwordLogin: "admin-only"` or `"off"` once single sign-on works ([SSO setup](oidc.md)).

One account may be signed in from any number of browsers at once: Kubeast sets no cap, and a new sign-in leaves the others as they are. Signing out ends that sign-in only; a password change, and an admin changing the account's role or password, end all of them.

## Open connections

A terminal, a followed log and a live list are authenticated when they open. The browser cannot hand them a new token afterwards, so they do not end with their token.

- k8s-service asks every 30 seconds whether the session behind each one still stands: the user's `token_version` is the same, the user or API key still exists, and the absolute session lifetime (`auth.sessionAbsoluteHours`) has not passed.
- When it does not, the connection ends within that interval and says why: a terminal prints the reason and hangs up its shell, a followed log adds the reason as its last line, and a live list goes to the sign-in page unless the browser already holds a newer session.
- A terminal or followed log ended this way leaves a `k8s.session.end` row.
- If the version cannot be read (the database is down), connections keep running for 5 minutes and then end without ending the sign-in: a live list connects again by itself, a terminal offers Reconnect, and a followed log says to open it again.
- New requests while the version cannot be read (a read with no answer within 2 s included, `docs/audit-log-plan.md` D4): auth-service refuses them with 503 and `Retry-After` within those 2 s. The other services take a request on the version they read in the last 5 minutes, and refuse it with 503 once that is older. A token older than the version read, or of a sign-in seen signed out, stays refused. None answers a token it could not check with 401, which the console reads as signed out; ai-service's MCP endpoint does, so an MCP client takes a database restart as an invalid token.
- A session with no activity keeps its open connections while the above holds. The token's expiry alone ends nothing, or a followed log would stop every `auth.tokenTTLMinutes`.
- Taking a permission from a custom role moves the `token_version` of the accounts holding it, so their open connections end within that interval; adding one or changing the description ends nothing.

## Access review

The access review puts "who can do what right now" on one page for periodic review, and records that the review was done. It maps to ISMS-P 2.5.6 (access rights review) and NIST 800-53 AC-2(j). Admin → Access review shows five sections as tables.

| Section | Contents | Flags |
|---|---|---|
| Users | email, team, global role, auth source, created date, **last login** (`auth_users.last_login_at`, recorded on every successful login, backfilled from the audit log), counts of cluster roles, API keys and temporary grants | `global_admin` (the global role carries `*` or any `admin.*` permission — the card "With admin permissions"; the name is kept for stored sign-offs), `never_logged_in`, `dormant` (no sign-in and no API key use for `dormantDays` — the activity the dormant lock reads: the later of the last sign-in and the newest use of any of the account's keys, each counted from creation when missing), `api_key_only` (no sign-in within `dormantDays`, or none, but a key used since — not dormant), `lock_exempt` (dormant, and the lock leaves it alone as an admin), `locked` |
| Cluster roles | cluster and role per user, permanent/via request, expiry and the role it reverts to | `temporary`, `admin_role`, `sensitive_access` |
| API keys | owner, name, prefix, cluster, role ceiling, created, expires, last used | `expired`, `expiring_30d`, `unused_30d` |
| Temporary access history | access requests since the last review: requester, cluster, role, duration, reason, approver, decision, end (the newest 5,000; past that the tab says how many there are) | — |
| Roles | name, system or not, permission list, number of users/bindings using it | `has_admin_permissions`, `sensitive_access`, `unused` |

- `sensitive_access` marks a role that reaches a node's shell, a pod's exec or Secret values (`resource.node.shell`, `resource.pod.exec`, `resource.secret.reveal`, or a wildcard covering one). The admin flags do not count these keys. It is not on the Users tab, because a global role's resource keys are not in the account's token.
- **CSV** download per tab (UTF-8 BOM, formula injection prevented).
- Each tab pages its rows as the other lists do: the page is as high as the screen, a page holds the rows that fit (or the 25, 50 or 100 chosen in the footer) and the search looks in every row of the tab.
- Cards at the top show the accounts with admin permissions (with the global admins among them — a global role carrying `*`, who reaches every cluster), dormant accounts, accounts never signed in, keys about to expire and active temporary grants, plus the **last review and next due date** (`intervalDays` later, flagged when past). The API keys tab counts every key, expired ones too (named beside the count); the "Active API keys" card leaves them out.
- The **Sign off** button at the top of the page opens a window that saves the whole report as of that moment, with a note (`access_reviews`, kept for `retention.reviewDays`, default 3 years). Past reviews can be opened from the list (paged like the tabs, with how many are kept) and downloaded again as the CSV of that time.
- Permissions: `admin.review.read`, `admin.review.export` and `admin.review.signoff`, all included in the system Admin role. The audit actions have the same names. The only write is the sign-off; access itself is changed on the existing screens.
- To turn it off, set `auth.accessReview.enabled: false`. The menu and API go away.
- Cost: 7 queries when the page opens, and a snapshot of tens of KB per sign-off.

## Dormant account auto-lock

The report above **shows** dormant accounts; this feature **closes** them without anyone looking. It addresses the ISMS-P 2.5.6 deficiency example "accounts not accessed for 6 months or more still active" and NIST 800-53 AC-2(3).

With `auth.dormantAccounts.enabled: true`, a sweeper inside auth-service runs every `sweepHours` (24). It locks **accounts with no login and no API key exchange** for `days` (90) and revokes their sessions. An account that was never used counts from its creation date.

A locked account is refused password login, SSO and API key exchange alike. The response is a plain 401, and the audit log records the reason as `reason: dormant`. The account gets back in only after an admin presses **Unlock** in Admin → User Management.

- With `exemptAdmins: true` (default), accounts whose roles carry the `*` or `admin.*` permission are not locked. If the last admin were locked too, no one could unlock anyone. They keep showing as `dormant` in the access review report instead, flagged `lock_exempt`.
- Admin → User Management shows a "Dormant lock"/"Locked" badge and an **Unlock** button on locked accounts. Unlocking an account with a global permission (`*`, `admin.*`) the admin lacks is refused; what the account holds per cluster does not matter. **Sweep dormant now** at the top runs the sweeper once right away (`admin.users.update`).
- Audit actions: `user.account.dormant_lock` (actor `system`), `admin.dormant.sweep` and `admin.users.unlock`.
- Turning it off stops the sweeper so no new locks happen, but accounts already locked stay locked until unlocked.
- The access review counts dormant accounts with the same activity (sign-in, API key use, creation) but its own `dormantDays` (the display threshold), so the two can differ, e.g. "flag from 60 days, lock at 90".

## Passwords

A password is checked when it is chosen: at sign-up (`auth.allowRegistration`), when an admin creates an account (the form or a file) and when a person changes their own. There is no rule on the kinds of characters; these are refused:

- Shorter than `auth.passwordMinLength` (12, never below 8) or longer than 128 characters. A character is a Unicode code point: a Hangul syllable is one, an emoji may be several (a family emoji is five), and a letter with a separate accent mark is two. Every byte goes into the hash (PBKDF2-SHA256, no bcrypt 72-byte cut).
- The account's address, or the part before its `@`.
- A password on the list of common passwords, in any case: the 10,000 most common of 8 to 11 characters and the 10,000 most common of 12 or more, from SecLists' Pwdb top-million list (MIT). Its source, commit and how it is made are in `services/auth-service-go/internal/security/wordlists/README.md`. Six more values are refused when they are the whole password: `123456789`, `1234567890`, `admin123`, `administrator`, `welcome1`, `kubernetes`.
- A password holding one of these anywhere, in any case: `password`, `passw0rd`, `qwerty`, `12345678`, `letmein`, `iloveyou`, `changeme`.
- A password holding a word of this product, in any case, with separators between its letters or with a stand-in for a letter (`0` o, `1` and `!` i, `3` e, `4` and `@` a, `5` and `$` s, `7` t): `kubeast`, `auth-service`, `ai-service`, `k8s-service`, `session-service`, `tool-server`. So `Kube-4st` and `t00l $erver` are refused. `ai-service` is refused only with no letter a to z right before it, so `thai-service-9` is taken.

The refusal names the rule in English (`password is too common`, `password must not contain "kubeast"`), and the admin's windows put it after "the password does not meet the policy". A refused password leaves one failure row with `error` = `password_rule` and neither the password, its length nor the rule's words: `user.create` with `reason: password` for an admin's creation, `user.register` at sign-up and `user.password.change` on one's own change.

Not checked:

- Signing in. A password chosen before a rule existed still signs in; the rules apply when it is next changed.
- The password an admin's reset makes (16 random letters and digits).
- The first admin's password, `DEFAULT_ADMIN_PASSWORD`, is not refused. The chart generates one. When one you set with `admin.password` breaks a rule above, auth-service at start and `reset-admin` log one warning that it does not meet the rules, the same line whichever rule it breaks, and go on; sign in with it and change it. At the starts after the first, auth-service logs it only while the admin account still opens with that value. Neither the value nor the rule is in the log, since a rule's words can tell part of the value.
- Whether a password is in a published set of breached passwords (ASVS V6.2.12). That needs an outside service or a large download, which Kubeast does not make.

## Audit sinks (S3 · webhook · email · file)

The audit log's primary store is the DB; sinks **copy** its rows **out**.

One auth-service replica keeps a cursor per sink in the DB ("how far it has sent") and sends rows in batches. A dead sink does not block requests, and sending resumes once it recovers. Delivery is at-least-once, so deduplicate by the record's `id`.

Without sinks, nothing changes.

| Type | Use | Secrets (Secret keys) |
|---|---|---|
| `s3` | long-term retention (S3, MinIO, GCS, R2). Time-partitioned NDJSON gzip | `accessKeyId`, `secretAccessKey`; without them, IRSA (role in `serviceAccounts.authService.annotations`) |
| `webhook` `json` | general purpose, such as SIEM or n8n (optional HMAC signature `X-Kubeast-Signature`) | `url`, `hmacSecret` |
| `webhook` `slack`, `teams`, `discord` | chat notifications. A field reaches the channel as plain words: no link, formatting or mention comes from a target's name or an error | `url` |
| `webhook` `telegram` | chat notifications (`chatId`) | `botToken` |
| `webhook` `pagerduty` | on-call (Events v2, one per event) | `routingKey` |
| `email` | email (SMTP, STARTTLS/TLS) | `username`, `password` |
| `file` | NDJSON on a PVC (`/var/lib/kubeast-audit`, `audit.fileSinkVolume`) | — |

`discord` was checked against a real Discord channel on 2026-10-05: a batch arrived as a message. `teams` and `pagerduty` follow each service's published payload format but have not been tested against the real services yet.

For `teams`, the `url` is a Teams Workflows webhook: a flow from the template "Send webhook alerts to a channel" (or "Post to a channel when a webhook request is received"). Microsoft retired the Office 365 connectors in 2026-05, so an Incoming Webhook address made with them no longer takes messages.

```yaml
audit:
  sinks:
    - name: archive                      # long-term retention, full history
      type: s3
      s3: {bucket: kubeast-audit, prefix: audit/, region: ap-northeast-2}
    - name: slack-danger                 # only risky actions to Slack
      type: webhook
      secret: kubeast-audit-slack        # kubectl create secret generic kubeast-audit-slack --from-literal=url=https://hooks.slack.com/...
      webhook: {format: slack}
      filter: {actions: ["k8s.*.delete", "k8s.pod.exec", "k8s.node.shell", "access.request.create", "admin.*"]}
retention:
  auditDays: 90                          # with S3 on, keep in the DB only the period the screen and CSV need
```

- **Filter**: the same wildcards as permission patterns (`k8s.*.delete`, `admin.*`) and `results: [failure]`. No filter means everything.
- **Starting point**: `s3` and `file` start from the beginning (the whole existing history), the rest from when they are turned on (change with `startFrom`).
- **Message size**: a `teams` card is kept under 24 KiB (Teams takes up to 28 KB in one message). A batch whose card would be larger goes out as several cards, and one line that is still too long is cut to 1000 characters. A `pagerduty` event over 512000 bytes (the Events API v2 limit) goes out without the row's `before` and `after` in `custom_details`, with a `note` saying so.
- **Teams**: the `url` is that of a Teams workflow (in the channel, Workflows → **Send webhook alerts to a channel**), which takes the Adaptive Card the sink sends. An Office 365 connector address (`*.webhook.office.com`) no longer works: Microsoft retired those connectors in May 2026.
- **PagerDuty**: each row is one incident (`dedup_key` `kubeast-audit-<id>`, so a row sent again is the same incident), and Kubeast never resolves it. Narrow the sink with `filter`, such as `results: [failure]` or `actions: ["k8s.*.delete"]`.
- **Signature**: `json` signs each batch with `hmacSecret` as its HMAC-SHA256 key and still does with one under 32 bytes, but auth-service then logs a warning at start (`audit sinks: the webhook hmacSecret is under 32 bytes`), so put 32 bytes or more (`openssl rand -hex 32`) in the Secret and on the receiver.
- **Teams pace**: `teams` cards go out at least 300 ms apart, across batches too, since Teams throttles a webhook that gets more than four requests in a second; five cards then reach it more than a second apart. After a 429 with `Retry-After` the sink waits at least that long before it sends again (a `Retry-After` past 5 minutes counts as 5 minutes).
- **A batch refused part way**: when a `teams` card or a `slack`, `discord` or `telegram` message is refused, the messages of its batch that went out before it are not sent again; the next try starts at the refused one. A `pagerduty` batch is sent again from its first event, whose dedup key keeps PagerDuty from opening a second incident.
- **S3 Object Lock (WORM, ISMS-P evidence)**: create the bucket with Object Lock and versioning, and set a **default retention** (compliance or governance mode, and a period).
  - Kubeast does not set retention per object.
  - IAM permissions on the sink's prefix: `s3:PutObject` and `s3:GetObject`. The anchor's **Verify** reads the digests back with `GetObject` (`<prefix>digests/*`), and a batch that a locked bucket refuses to write again is read back (below). Without `s3:GetObject`, Verify marks each anchor's object check as failed with the access error, and such a batch keeps failing.
  - In compliance mode, not even root can delete during the period.
- **Google Cloud Storage and Cloudflare R2** do not take S3 Object Lock. Use their own retention: a GCS bucket retention policy (Bucket Lock makes it permanent), or an R2 bucket lock rule on the prefix.
  - Such a bucket refuses to replace an object: GCS answers 403 (`retentionPolicyNotMet`), R2 answers 409. A batch is sent again when the cursor did not move after a write that went through, and it goes to the same key. When that second write is refused, Kubeast reads the key back and counts the batch as sent if the object holds the same bytes. If it holds other bytes or cannot be read, the send stays failed and the sink stalls.
  - Leave `sse` empty. R2 refuses the `x-amz-server-side-encryption` header, and GCS encrypts stored objects without it.
  - GCS: `endpoint: https://storage.googleapis.com` and a service account's HMAC key as `accessKeyId` and `secretAccessKey`. For this endpoint only, Kubeast leaves `Accept-Encoding` out of the request signature and drops the `x-id` query parameter, which GCS needs; requests to other endpoints are unchanged. `region` can stay empty or be `auto`.
  - R2: `endpoint: https://<account id>.r2.cloudflarestorage.com`, `region: auto` (empty works too), and the S3 keys of an R2 API token.
- **MinIO**: the community edition is published as source only since 2025-10 (no new binaries or container images), and its repository is archived; the last release tag is `RELEASE.2025-10-15T17-29-55Z`. Build the server yourself from a release tag (`go install github.com/minio/minio@<tag>`, or the `Dockerfile` in the repository), or use another S3-compatible store. Set `endpoint` and `forcePathStyle: true`.
- **Retention**: even past `retention.auditDays`, **rows not yet sent to a sink are not deleted**. A stalled sink shows up as the alert `KubeastAuditSinkStalled`. Related metrics: `kubeast_audit_sink_pending`, `_failures_total` and `_last_success_timestamp_seconds`.
- **Network**: 443 is open. For SMTP (587/465) or in-cluster endpoints, add NetworkPolicy rules to `audit.sinkEgress`.

On local kind, `kind-deploy.sh` also brings up `deploy/kind/devtools.yaml`, and the dev values point three sinks at it. It contains:

- versitygw as an S3 stand-in, with an Object Lock bucket
- Mailpit
- a webhook receiver

To open the mail inbox, run `kubectl -n kubeast-devtools port-forward svc/mailpit 8025`.

## Audit log integrity (hash chain · S3 anchor)

This feature makes it possible to tell whether audit rows were changed or deleted later.

- Every `audit.integrity.sealSeconds` (default 10 seconds), auth-service chains new rows with a sha256 that includes the previous row's hash (`chain_seq`, `prev_hash`, `row_hash`).
- When `audit.integrity.anchor.sink` names an S3 sink, auth-service writes the chain head as a digest JSON to `<prefix>digests/` in that bucket every `anchor.hours` (whole hours, default 24).
- The bar at the top of Admin → Audit Logs shows the seal position and the last anchor. It has a **Verify** button (by default from the last anchor, including a check against the sink objects) and an **Anchor now** button.
- Both buttons are recorded as audit rows (`admin.audit.verify`, `admin.audit.anchor`). The periodic anchor is recorded as `audit.chain.anchor` (actor `system`).

```yaml
audit:
  sinks:
    - name: archive
      type: s3
      s3: {bucket: kubeast-audit, prefix: audit/, region: ap-northeast-2}
  integrity:
    enabled: true        # default: chain only (no dependencies)
    sealSeconds: 10
    anchor:
      sink: archive      # name of the s3 sink above. Empty = no anchor
      hours: 24
```

- **The trust anchor is the bucket's Object Lock.** Someone who can change both the DB and S3 can also rewrite the anchors, so set a default retention on the bucket that holds the digests. Digests are not signed.
- **Independent verification**: the same formula can be recomputed with psql, without Kubeast (`CanonSQL` in `services/auth-service-go/internal/auditchain`, [docs/audit-log-plan.md](audit-log-plan.md) §7).
- **Limits**: the chain alone shows only that the rows it still has link up.
  - Rows deleted in the window before sealing (≤ `sealSeconds`) are not caught.
  - Sealed rows cut from the end of the chain after the last anchor (up to `anchor.hours`) are not caught: what remains is a shorter chain that is whole, and an anchor taken after the cut does not catch them either.
  - With no anchor sink (the default), someone who can write to the database can recompute the whole chain, and nothing outside the database disagrees.
  - To narrow these, set an anchor sink, shorten `anchor.hours`, and compare the rows with what left the database: the stdout mirror or a sink's copies.
  - If the feature was turned off and on again, that period shows in the verification result as having no anchor.
  - Retention (`retention.auditDays`) deletes only a prefix of the chain.
- Metrics: `kubeast_audit_chain_sealed_seq`, `kubeast_audit_chain_unsealed_rows` and `kubeast_audit_anchor_last_timestamp_seconds`.

On local kind, the dev values anchor to the `dev-s3` stand-in (`e2e/tests/audit-integrity.spec.ts`).

## Session recording (exec · node shell)

When session recording is on (`sessionRecording.enabled`, default off), the **output printed** to Pod exec and node shell terminals is recorded as asciicast v2. This is what the user saw: typed commands show through the echo, and password input that is not echoed is not kept.

When a session opens, the terminal first prints one line, "This session is recorded" ("이 세션은 녹화됩니다" on a Korean screen). The recording keeps that line too. The audit row (`k8s.pod.exec` or `k8s.node.shell`) gets a `recording_id`.

An exec through an AI tool has no recording: it is one command and its result, not a terminal. Its command, masked, is in the `k8s.pod.exec` row and in `ai.tool.execute` or `ai.mcp.call`. A terminal's own command is masked in its row the same way.

- **Storage**: during the session, k8s-service writes to a local volume and uploads chunks every `chunkSeconds` (default 30 seconds). If the k8s-service pod disappears, only the last chunk interval is lost. The store is one of:
  - `s3`: recommended for production, with the same fields as the audit S3 sink. S3 keys are mounted as files, so they do not touch k8s-service's IRSA identity. For Google Cloud Storage (`endpoint: https://storage.googleapis.com`) it signs its requests as the audit S3 sink does, leaving `Accept-Encoding` out of the signature and dropping `x-id`; requests to other endpoints are unchanged.
  - `database`: 1 MiB per session, for small installs without S3.
  - `file`: a PVC.
- **Interrupted sessions**: a session cut off for reasons on the k8s-service side stays as `interrupted`.
  - A graceful shutdown (rollout, drain) or a container restart uploads all the remaining output.
  - If the pod disappears entirely, only the chunks uploaded before that remain. Another k8s-service marks its recordings `interrupted` one to one and a half minutes after that pod last said it holds them.
  - During a rollout the new pod starts while the old one still records; it leaves those recordings to the old pod.
  - The size in the list is the size kept (uploaded). The play button is disabled when no chunk was uploaded.
- **When the terminal drops**: if the terminal goes away without `exit` because the browser tab was closed or the network dropped, k8s-service sends Ctrl-C and Ctrl-D to the shell to end it.
  - The container runtime does not clean up the processes of a disconnected exec.
  - A foreground program that ignores these keys, such as an editor, may be left running.
- **Failures**:
  - If recording cannot start because the local volume cannot be written, the session is refused (`required: true`).
  - If an upload to the store fails, or one chunk does not finish within 30 seconds, the session goes on. Uploads are retried, and the problem shows up as the alert `KubeastSessionRecordingUploadStalled`.
  - Past `maxBytes` per session (default 64 MiB; 1 MiB in the `database` store), only the recording stops. The session goes on and its terminal is not told, so output after that point is not recorded. The recording ends with a marker saying so and the list shows ✂. The open and failure rows in the audit log stay as they are. `required` is about starting a recording, not this.
- **Playback**: in Admin → Session recordings (permission `admin.sessions.read`), you can play a recording or download the `.cast` or a text copy. Exec rows in Audit Logs play too. Every time a recording is opened, `admin.session.read` is audited.
  - That permission reaches the recordings of every cluster, also one its holder has no grant on, unlike the other admin permissions: an auditor's job crosses clusters. A recording shows whatever was printed in the terminal, Secret values included, so give it as you would access to those clusters.
  - The list comes a page at a time (`GET /api/v1/cluster/recordings`, `limit` and `offset`), and its `X-Kubeast-Total` header is how many recordings match the filter; the list's footer and the AI tool `session_recordings` give that count.
- **Player and CSP**: the player (asciinema-player) runs the terminal in WebAssembly. That is why the `script-src` of the CSP the gateway sends includes `'wasm-unsafe-eval'`, not `'unsafe-eval'` (`helm/kubeast/files/nginx.conf`).
  - If an Ingress or proxy in front overwrites the CSP header, it must allow the same value for playback to work. Without it, the player stops at the ▶ button and `--:--`.
- **Retention**: remote objects are left to the bucket lifecycle and Object Lock; list rows follow `retention.auditDays`.

```yaml
sessionRecording:
  enabled: true
  s3: {bucket: kubeast-sessions, prefix: sessions/, region: ap-northeast-2}   # s3:PutObject·GetObject on the k8s-service role
```

## What masked Helm values do not hide

Without `resource.secret.reveal` a release's values read masked, and the upgrade preview does not say whether a value written over the hidden one was right. A chart can give the value away by what it renders from it:

- A chart that renders a hidden value's checksum (`checksum/secret: {{ .Values.adminPassword | sha256sum }}`, the usual way to roll a Deployment on a change) puts that hash on the Deployment, where whoever reads the Deployment or the release's manifest can read it and try guesses against it. In the preview a right guess and a wrong one differ on that line.
- The same goes for any other value the chart renders from it into something that is not a Secret.

Kubeast does not hide those lines: the hash also stands on the object in the cluster for anyone who can read it, and hiding it from the preview would hide that a rollout is coming. Keep such a value in a Secret the chart references (`existingSecret`) and take its checksum from something other than the value, or do not give `helm` editing rights on a release to someone who must not be able to try guesses.

## AI tool calls in the cluster's audit log

Each AI tool call shows who the cluster saw it as and the cluster requests it made: the 🔐 line and "🧾 Cluster requests" in the chat's tool block, `after.access` and `after.requests` in its audit row.

A write tool's arguments stay as written only while the call needs them. The answer the server saves, and the stream the page saves a stopped answer from, hold a masked copy with the same fields, so the tool block still says what was asked. The approval row holds the real arguments for the waiting card, and the same copy once the call has run, been rejected or expired, or was ended as interrupted because its ai-service stopped during the run (`ai.tool.interrupt`: at once by that ai-service when its shutdown cuts the run, otherwise by the first ai-service to look once 10 minutes have passed since the approval: a new approval card, the card opened, or a process's first database use; until one looks, the row keeps the real arguments). What cannot be read safely keeps its field and no value.

- Kubeast sends each request of a tool call with its own `Audit-ID` header: `kubeast-` and 32 hex characters.
- The API server takes that value as the audit event's `auditID` and returns it in the response. ✓ next to a request means it came back.
- Requests the API server hands to the kubelet (exec, attach, port-forward) may come back without it. They are marked "not echoed" and are still in the cluster's audit log under the same ID.
- To find a call in the cluster's audit log, search for its ID.
  - `auditID` is the ID Kubeast showed.
  - `user` is Kubeast's own credential.
  - `impersonatedUser` is the person, or `kubeast:investigator` for an alert investigation. Its groups are the ones Kubeast showed plus `system:authenticated`, which the API server adds to every impersonated user.
  - A tool call's access checks are asked as the person even with `auth.impersonation.sharedReadChecks` on. The screens' read checks that setting shares are in the log under `kubeast:group-check:<made at each start>` with the person's groups, not under a person ([cluster requirements](cluster-requirements.md) §1).
- The cluster keeps such a log only with API server auditing on.
  - kubeadm and self-managed clusters: `--audit-policy-file` and `--audit-log-path` on kube-apiserver.
  - Amazon EKS: control plane logging with the `audit` log type, in CloudWatch Logs `/aws/eks/<cluster>/cluster`.
  - GKE and AKS: their own audit log settings.
- An answer Kubeast gave from its own cache reads "answered from Kubeast's own store". No cluster request was made, so the cluster's log has nothing for it.
- The tools that run kubectl do not talk to the cluster themselves. kubectl gets a kubeconfig for one run that points at a proxy inside tool-server (loopback only, TLS with a certificate made at start, a token for that run).
  - The proxy drops any identity kubectl sends (`Authorization`, `Impersonate-*`, `Audit-ID`).
  - It sends each request with the cluster's credential, the person's impersonation and a new `Audit-ID`, and lists it.
  - exec, attach, port-forward and log streams pass through it too. An upgraded connection (exec) is listed when it ends, with status 101.
  - kubectl's own discovery reads (`/api`, `/apis`, `/openapi`) go through it but are not listed.
  - `TOOL_SERVER_KUBECTL_PROXY=false` on tool-server sends kubectl to the cluster directly with `--as`, without the list. Nothing then reads its requests, so [Kubeast's own and the node shell's namespaces](cluster-requirements.md#who-reaches-kubeasts-own-namespace) are held by kubectl's arguments (a list of kinds such as `pods,secrets` kind by kind), and every namespace's Secrets are refused to anyone but a global admin on the cluster Kubeast runs on.
  - A proxy that was to run and did not start (the variable left as it is) leaves the kubectl tools refused with that reason until tool-server restarts, instead of sending them directly. The other tools and the screens are unaffected.
  - On both paths a call that names no namespace works in `default`: the kubeconfig kubectl reads names it in its context, as `kubectl config set-context --namespace` does, and a namespace a registered kubeconfig names is not used. Without it, kubectl in the tool-server pod would take the pod's own namespace.

## Gateway response headers

The gateway (`helm/kubeast/files/nginx.conf`) sends these headers on every answer: the console's page, its files and the API alike.

- `Content-Security-Policy`: scripts only from the console's own files (with `'wasm-unsafe-eval'` for the session recording player), no frame of the console on another site (`frame-ancestors 'none'`), no `<base>` element (`base-uri 'none'`) and no plugin (`object-src 'none'`). If the filter on a chat answer's HTML missed something, no script would run (ASVS 5.0 V3.4.3).
- `X-Content-Type-Options: nosniff` and `X-Frame-Options: DENY`: the browser reads each answer as the type it names, and shows the console in no other site's frame.
- `Referrer-Policy: same-origin`: a site opened from the console (a link in the YAML editor, the identity provider at sign-in) is not told the console's address. Requests to the console keep the full one. ASVS 5.0 V3.4.5 counts an internal console's host name as worth keeping.
- `Strict-Transport-Security` (two years, subdomains too): a browser that has reached the console over HTTPS keeps to HTTPS.
- `Cache-Control: no-store` on every answer under `/api/`: no browser or proxy keeps an API answer, Secret values among them (ASVS 5.0 V14.3.2). The console's files keep their own caching. The event streams, the one an MCP client opens among them, send `no-store` themselves.

The gateway adds `Cache-Control` and `nosniff` only to an answer whose service sent none, so each goes out once. The services name each body's type: the event streams `text/event-stream; charset=utf-8`, their refusals `application/json` (ASVS 5.0 V4.1.1).

These values are fixed in `nginx.conf`, not chart values: Docker Compose mounts the same file with no template, so a chart value would set the two install paths apart. An Ingress or proxy in front of the gateway that replaces or drops them changes what the browser gets; keep the same values there (the CSP also under "Session recording" above).
