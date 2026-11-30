**English** | [한국어](ko/getting-started.md)

# Installation and first setup

## Quick start

All component images and the Helm chart are published as **public packages on GitHub Container Registry (ghcr.io)**, so they install right away without building anything.
Public packages have no anonymous pull rate limit.

Install from the released chart (`oci://ghcr.io/junginho0901/charts/kubeast`), which carries that release's image versions.
`helm/kubeast` in the repository source is for development, so its image versions do not match the release.

### Option 1. Install script (a K8s cluster that is already running)

Download the tagged script, check its contents, then run it (do not run an unreviewed script directly with `curl | bash`).

```bash
curl -fsSLo install.sh https://raw.githubusercontent.com/junginho0901/Kubeast/v0.8.1/install.sh
less install.sh
bash install.sh
```

Options:

```bash
# Change the NodePort (default 30333)
bash install.sh --node-port 30333

# LoadBalancer (cloud environments)
bash install.sh --load-balancer

# Set the namespace
bash install.sh --namespace my-ns

# Set the chart version
bash install.sh --version 0.8.1
```

> Prerequisites: `kubectl`, `helm`, and a reachable Kubernetes cluster.

### Option 2. Using Helm directly

```bash
helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.1 \
  --namespace kubeast --create-namespace \
  --set ai.openaiApiKey=$OPENAI_API_KEY     # optional: can also be registered in the UI later

# Lightest: console, management and audit only, without AI or cache (6 pods, docs/architecture.md "Resource usage")
helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.1 -n kubeast --create-namespace \
  -f https://raw.githubusercontent.com/junginho0901/Kubeast/v0.8.1/helm/kubeast/values-minimal.yaml
```

### Option 3. Docker Compose (single host, no cluster)

```bash
git clone --branch v0.8.1 --depth 1 https://github.com/junginho0901/Kubeast.git
cd Kubeast

./install-docker.sh
#   --port 9000                             # Gateway port (default 8000)
#   --uninstall                             # remove containers + volumes
```

The script prints the address and the admin password once sign-in answers.

- Sign in, and the Setup page asks for the kubeconfig of the cluster to manage.
  - Its server address must be reachable from inside the containers. `127.0.0.1` or `localhost` (kind, minikube) points at the container itself.
  - For a kind cluster, paste `kind get kubeconfig --internal --name <cluster>` and connect the containers that talk to it to kind's network: `docker network connect kind <dir>-auth-service-1`, and the same for `k8s-service` and `tool-server` (`<dir>` is the checkout folder's name, the Compose project).
- Only the gateway port is published. Reach the other services with `docker compose exec`.
- Running the script again (for example with another `--port`) keeps the passwords and keys in `.env`, because the database volume keeps the password it was created with.
- Stopping or replacing a container (`docker compose stop`, `up` with a new image) gives each Kubeast service 35 s to finish (`stop_grace_period`), the chart's grace period with the default `podShutdown.preStopSeconds: 5` for a pod that runs no terminal drain. k8s-service runs none here: Compose stops a container before it starts the next, so no other server would take its terminals over. PostgreSQL and Redis get 30 s, the Kubernetes default grace period. Docker's default of 10 s would stop a service in the middle of its shutdown and can cut PostgreSQL's.

`docker-compose` pulls the published images. By default it uses the version of the tag you checked out; set `KUBEAST_TAG` to change it.
To build from source:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

### Upgrade

Going from 0.8.0 to 0.8.1, read [Upgrading from 0.8.0 to 0.8.1](upgrade-0.8.1.md) first, going from 0.7.9 to 0.8.0, [Upgrading from 0.7.9 to 0.8.0](upgrade-0.8.0.md), going from 0.7.8 to 0.7.9, [Upgrading from 0.7.8 to 0.7.9](upgrade-0.7.9.md), and going from 0.7.7 to 0.7.8, [Upgrading from 0.7.7 to 0.7.8](upgrade-0.7.8.md): what to check before, what changes, and how to go back.
Upgrade one release at a time, as the [Support policy](support-policy.md#upgrading) says; it also says which releases get fixes.

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.8.1 \
  -n kubeast --reset-then-reuse-values
```

`--reset-then-reuse-values` keeps the values you set and adds what the new version brings. `--reuse-values` keeps the defaults of the version you installed, so a value a later version added is missing and the images stay at that version; the chart stops such an upgrade with this hint and leaves the release as it was. A values file of your own copied from `helm show values` of 0.7.7 or later stops the same way. One copied from 0.7.6 or earlier holds no `chartVersion`, and stops on its `global.imageTag`, that version's tag, from 0.7.8 on. Leave `chartVersion` and `global.imageTag` out of a values file of your own. A `global.imageTag` of an image you built yourself, not a release's `vX.Y.Z`, is not stopped. A value you set that the new version no longer reads stops the upgrade too, saying what to set instead; take it out of your values.

Upgrading to 0.7.8 renames the custom roles whose names make another role's group or a built-in's (`ADMIN` beside `Admin`) to `<name>-renamed-<id>` and removes their cluster grants, with an audit row for each change. [Features](features.md) "Role names" says what changes and what to do after. Before the upgrade, this query on Kubeast's database (it reads only) lists the roles it will rename, the role whose group each shares (`same_group_as`), and how many grants, restores of a temporary grant, pending or approved access requests and account levels each holds. The account levels of a role whose `same_group_as` is `Pending` move to the built-in `Pending`; the others stay on the renamed role.

```sql
WITH b(name, slug) AS (VALUES ('Pending', 'pending'), ('Member', 'member'), ('Read', 'read'), ('Write', 'write'), ('Admin', 'admin')),
s AS (
  SELECT ro.id, ro.name, ro.is_system,
         (SELECT coalesce(string_agg(CASE WHEN p BETWEEN 97 AND 122 OR p BETWEEN 48 AND 57 OR p IN (45, 46, 95) THEN c
                                          WHEN p < 128 THEN '-'
                                          WHEN p < 65536 THEN '~' || lpad(to_hex(p), 4, '0')
                                          ELSE '~~' || lpad(to_hex(p), 6, '0') END, '' ORDER BY i), '')
            FROM unnest(string_to_array(translate(btrim(ro.name, E' \t\n\u000b\f\r\u0085                 　'),
                                                  E'ABCDEFGHIJKLMNOPQRSTUVWXYZİK', 'abcdefghijklmnopqrstuvwxyzik'), NULL))
                 WITH ORDINALITY AS t(c, i),
                 LATERAL ascii(c) AS p) AS slug
    FROM roles ro),
g AS (
  SELECT s.*, b.name AS builtin_name, coalesce(s.name = b.name, false) AS is_builtin,
         coalesce(b.name, first_value(s.name) OVER w) AS keeper, row_number() OVER w AS place
    FROM s LEFT JOIN b ON b.slug = s.slug
  WINDOW w AS (PARTITION BY s.slug ORDER BY coalesce(s.name = b.name, false) DESC, s.is_system DESC, s.id))
SELECT g.id, g.name, g.keeper AS same_group_as,
       (SELECT count(*) FROM user_cluster_roles u WHERE u.role_id = g.id) AS grants,
       (SELECT count(*) FROM user_cluster_roles u WHERE u.restore_role_id = g.id) AS restores,
       (SELECT count(*) FROM access_requests a WHERE a.role_id = g.id AND a.status IN ('pending', 'approved')) AS open_requests,
       (SELECT count(*) FROM auth_users a WHERE a.role_id = g.id) AS account_levels
  FROM g
 WHERE NOT g.is_builtin AND (g.place > 1 OR g.builtin_name IS NOT NULL)
 ORDER BY g.id;
```

A pod of the version before keeps serving while the migration runs, and a grant it writes in the moment before the migration commits stays on the renamed role. Right after the upgrade, before anyone grants a renamed role again, this query lists such grants; it lists none in the usual case. Remove one in Cluster access unless the role is wanted.

```sql
SELECT g.user_id, g.cluster_id, r.name
  FROM user_cluster_roles g JOIN roles r ON r.id = g.role_id
 WHERE r.id IN (SELECT target_id::int FROM auth_audit_logs
                 WHERE actor_user_id = 'system' AND actor_email = 'migration' AND action = 'admin.roles.update');
```

Upgrading to 0.7.8 also gives a new group to each role whose name has characters outside ASCII: 0.7.7 wrote each such character as `-` (`운영팀` acted as `kubeast:role:---`), 0.7.8 writes `~` and its code point (`kubeast:role:~c6b4~c601~d300`, [Features](features.md) "Role names"). A cluster that allows and binds only the old group refuses those people's requests (403) until the new group is allowed and bound there. On every registered cluster other than the one Kubeast runs in, apply the custom roles template again (`scripts/render-target-rbac.sh`, [Cluster requirements](cluster-requirements.md) §1) and delete the bindings it made for the old group, named `kubeast-role-<old slug>-<ClusterRole>` (`kubeast-role-----view` for `운영팀` bound to `view`): `kubectl apply` does not delete them. On the cluster Kubeast runs in, `helm upgrade` replaces them. On every cluster, change each `kubeast:role:<old slug>` you wrote yourself, in an impersonation rule or a binding, to the new group. Before the upgrade, this query (it reads only) lists those roles with the group each acts as in 0.7.7 and in 0.7.8; it lists none when every role name is ASCII.

```sql
WITH s AS (
  SELECT ro.name,
         string_agg(CASE WHEN p BETWEEN 97 AND 122 OR p BETWEEN 48 AND 57 OR p IN (45, 46, 95) THEN c ELSE '-' END, '' ORDER BY i) AS slug_0_7_7,
         string_agg(CASE WHEN p BETWEEN 97 AND 122 OR p BETWEEN 48 AND 57 OR p IN (45, 46, 95) THEN c
                         WHEN p < 128 THEN '-'
                         WHEN p < 65536 THEN '~' || lpad(to_hex(p), 4, '0')
                         ELSE '~~' || lpad(to_hex(p), 6, '0') END, '' ORDER BY i) AS slug_0_7_8
    FROM roles ro,
         unnest(string_to_array(translate(btrim(ro.name, E' \t\n\u000b\f\r\u0085                 　'),
                                          E'ABCDEFGHIJKLMNOPQRSTUVWXYZİK', 'abcdefghijklmnopqrstuvwxyzik'), NULL))
           WITH ORDINALITY AS t(c, i),
         LATERAL ascii(c) AS p
   GROUP BY ro.id, ro.name)
SELECT name, 'kubeast:role:' || slug_0_7_7 AS group_0_7_7, 'kubeast:role:' || slug_0_7_8 AS group_0_7_8
  FROM s
 WHERE slug_0_7_7 <> slug_0_7_8
 ORDER BY name;
```

From 0.7.8 k8s-service and tool-server sign in to the chart's Redis as users of their own. With `secrets.existingSecret`, Redis keeps one password until you add `REDIS_K8S_SERVICE_PASSWORD`, `REDIS_PROBE_PASSWORD` and, with the AI on, `REDIS_TOOL_SERVER_PASSWORD` to that Secret and set `redis.acl.existingSecretHasKeys: true` ([Redis users](configuration.md#redis-users)).

From 0.7.8, `pdb.minAvailable` is gone: a service gets a PodDisruptionBudget only when it is set to two or more replicas or autoscales with `minReplicas` 2 or more, and `pdb.maxUnavailable` (1) says how many of them a node drain may evict at once. Values that still set `pdb.minAvailable` stop the upgrade and say so; take it out, and set `pdb.maxUnavailable` if you want another number.

From 0.8.1 the answers of `POST /api/v1/auth/login` and `POST /api/v1/auth/refresh` are `{"user": …}` and carry no token. The console needs nothing. A script that reads `access_token` from that body gets none, and its next request is answered 401: have it read the session cookie from the answer's `Set-Cookie` header, or use an API key ([Security and audit](security-audit.md#sign-in)).

**The default model is `gpt-6-luna` from 0.7.8, in place of `gpt-4o-mini`.** OpenAI shuts down `gpt-4o-mini-2024-07-18` on 2027-01-14 and names `gpt-6-luna` as its replacement ([deprecations](https://developers.openai.com/api/docs/deprecations)).

- An upgrade leaves the model of every saved setting as it is, also the `default-openai` setting ai-service made from `ai.model` at its first start. Change it in **Admin > AI Models** before 2027-01-14.
- A gateway (LiteLLM and the like) answers only the model names it maps. Add `gpt-6-luna` there before a setting uses it.
- `gpt-6-luna` takes tools in Chat Completions only at `reasoning_effort: "none"`. Kubeast sends it on every call to the names `gpt-6-sol` and `gpt-6-luna` on the OpenAI and Azure OpenAI providers. A setting that reaches `gpt-6-luna` under another name (a gateway alias, provider `custom`, an Azure deployment) gets a tool call that is refused with OpenAI's 400 "Function tools with reasoning_effort are not supported" again at `none` and sends `none` from then on, in each ai-service pod until it restarts ("AI assistant" in [Features](features.md)). A refusal worded otherwise is not sent again at `none`; whether Azure OpenAI and gateways use OpenAI's words has not been checked. To send it from the first call, put `"reasoning_effort": "none"` in that setting's options.
- An install with no saved setting and no `ai.model` of its own (a gateway at `ai.baseUrl` with no key) sends `gpt-6-luna` from the upgrade on. Map it on the gateway first, or set `ai.model` to a name the gateway maps.
- A values file of your own that sets `ai.model: gpt-4o-mini` (one copied from `helm show values` of 0.7.7, for example) keeps it. Change it before 2027-01-14.
- Docker Compose reads `OPENAI_MODEL` from `.env`, and `install-docker.sh` run again keeps the `OPENAI_MODEL` and `OPENAI_BASE_URL` already there. A `.env` written by 0.7.7 or earlier names `gpt-4o-mini`: change it before 2027-01-14. Like `ai.model`, it names the model only while no setting is saved.
- With `KUBEAST_TAG` set to v0.7.7 or earlier, keep `OPENAI_MODEL` at a model those images can use: they send no `reasoning_effort`, so every tool call to `gpt-6-luna` is refused.
- Price per 1M tokens: `gpt-6-luna` $0.10 input and $0.50 output, `gpt-4o-mini` $0.15 and $0.60. A request of more than 272K input tokens to `gpt-6-luna` is billed at twice the input and cached input prices and 1.5 times the output price, for the whole request. Reasoning tokens are billed as output ([pricing](https://developers.openai.com/api/docs/pricing), [model](https://developers.openai.com/api/docs/models/gpt-6-luna), [reasoning](https://developers.openai.com/api/docs/guides/reasoning), read 2026-11-15).

**From 0.8.1, auth-service signs tokens only with an RSA key of 2048 bits or more.** With a smaller key it stops at start, and its log names the key file and its size (`… jwt_private.pem is a 1024-bit RSA key; auth-service signs tokens only with RSA keys of 2048 bits or more …`).

- The key the chart makes (`kubeast-auth-keys`) is 4096 bits, and the key auth-service makes in the Docker Compose volume `auth_keys` is 2048 bits. These installs need nothing.
- Only a key you put there yourself can be too small: the Secret named in `auth.signingKey.existingSecret`, a key you put into `kubeast-auth-keys` in place of the chart's, or a file you placed in the `auth_keys` volume.
- Before you upgrade, read its size. These commands print one line such as `Public-Key: (2048 bit)` and nothing of the key itself:

```bash
# K8s / Helm — the Secret named in auth.signingKey.existingSecret, or kubeast-auth-keys
kubectl -n kubeast get secret <your-secret> -o go-template='{{index .data "jwt_private.pem" | base64decode}}' \
  | openssl pkey -pubout | openssl pkey -pubin -noout -text | head -1

# A key file of your own
openssl pkey -in jwt_private.pem -pubout | openssl pkey -pubin -noout -text | head -1
```

- Under 2048 bits, make a new key (`openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out jwt_private.pem`) and put it where the old one was (your Secret, or where it comes from), then restart auth-service (`kubectl -n kubeast rollout restart deploy/auth-service`, or `docker compose up -d auth-service`). Every token signed with the old key stops working, so everyone signs in again.
- If you upgrade first: on Kubernetes the new auth-service pod stops at start, before it opens the database, and the old pod keeps serving, so its rollout does not finish until the key is replaced. The new pods of the other services refuse the tokens the old pod signs with that key (below), so nobody can use the console once those pods serve. Under Docker Compose auth-service stops and restarts, and nobody can sign in until the key is replaced or `KUBEAST_TAG` is set back.

**From 0.8.1, the secrets the services share are 32 bytes or more.** These are `AI_APPROVAL_SECRET`, `INTERNAL_API_TOKEN` and, with `features.alertInvestigation` on, `ALERT_WEBHOOK_TOKEN`. A service that reads a shorter one stops at start, and its log names the variable and its length, never the value (`… INTERNAL_API_TOKEN is 20 bytes; Kubeast services start only with shared secrets of 32 bytes or more …`).

- The values the chart makes (`kubeast-secrets`) are 40 characters. `install-docker.sh` writes 64 characters for `AI_APPROVAL_SECRET` and 40 for `INTERNAL_API_TOKEN` (64 on a new install from 0.8.1). These installs need nothing.
- Only a value you set yourself can be too short: one in the Secret named in `secrets.existingSecret`, one you put into `kubeast-secrets` in place of the chart's, or one you wrote into the Docker Compose `.env`.
- Before you upgrade, read their lengths. These commands print a number for each key, `not set` for one the Secret does not hold, and nothing of the values. They count quotes in `.env`, and spaces or a line break around a value, which the services do not:

```bash
# K8s / Helm — the Secret named in secrets.existingSecret, or kubeast-secrets
for k in AI_APPROVAL_SECRET INTERNAL_API_TOKEN ALERT_WEBHOOK_TOKEN; do
  printf '%s ' "$k"; kubectl -n kubeast get secret <your-secret> -o go-template="{{with index .data \"$k\"}}{{. | base64decode | len}}{{else}}not set{{end}}"; echo
done

# Docker Compose — the .env next to docker-compose.yml
for k in AI_APPROVAL_SECRET INTERNAL_API_TOKEN; do
  printf '%s ' "$k"; grep "^$k=" .env | cut -d= -f2- | tr -d '\n' | wc -c
done
```

- Under 32, make a new value (`openssl rand -hex 32`) and put it in place of the old one (your Secret, or where it comes from, or `.env`). Then restart the services that read it: `kubectl -n kubeast rollout restart deploy/auth-service deploy/k8s-service deploy/tool-server deploy/ai-service` (also `deploy/k8s-service-stream` with `streams.enabled`), or `docker compose up -d`. Until they have all restarted, a call between a pod with the old value and one with the new value is refused, and an approval given then may need to be given again.
- A new `ALERT_WEBHOOK_TOKEN` also changes each cluster's own token, which is made from it: put the new tokens in each Alertmanager's `http_config` ([Cluster requirements](cluster-requirements.md) §13).
- If you upgrade first: on Kubernetes the new pods of those services stop at start and the old pods keep serving, so their rollouts do not finish until the value is replaced. With `migrations.mode: job` and a short `INTERNAL_API_TOKEN`, the migration Job stops first (`kubectl -n kubeast logs job/kubeast-migrate`) and the upgrade fails there, before it changes the database or a workload. Under Docker Compose those services stop and restart until the value is replaced or `KUBEAST_TAG` is set back.

**From 0.8.1, an RSA key under 2048 bits is not used to check a token.** This reaches an install with `auth.oidc.enabled` whose provider signs ID tokens with such a key: that SSO sign-in is refused with `oidc_token`, and the auth-service log names the key (`OIDC: an RSA key of the provider under 2048 bits is not used …`, with its `kid` and size). Sign-in with a password, where `auth.passwordLogin` allows it, goes on. The other services check Kubeast's own tokens by the same rule, which changes something only for an install whose signing key is under 2048 bits (above).

- Before you upgrade, read the sizes of the provider's RSA keys (public keys; the command prints each `kid` and its size in bits, to the byte):

```bash
curl -s "$(curl -s <issuerUrl>/.well-known/openid-configuration | jq -r .jwks_uri)" \
  | jq -r '.keys[] | select(.kty == "RSA") | "\(.kid) \((.n | length) * 6 / 8 | floor * 8)"'
```

- Under 2048, give the provider a signing key of 2048 bits or more and have it sign ID tokens with that key.

### Uninstall

```bash
helm uninstall kubeast -n kubeast      # K8s
./install-docker.sh --uninstall        # Docker
```

`helm uninstall` leaves what holds your data, so installing the release again in the same namespace takes it up:

| Stays | What it holds |
|---|---|
| PersistentVolumeClaim `kubeast-postgres-data` | The database (`postgresql.persistence.resourcePolicy: keep`) |
| Secret `kubeast-secrets` | The database and admin passwords, the AI keys set in the values, the webhook and internal tokens |
| Secret `kubeast-auth-keys` | The keys that sign sign-in tokens |
| Secret `kubeast-redis-users` | The passwords of the Redis users ([Redis users](configuration.md#redis-users)) |
| Secrets labelled `app.kubernetes.io/managed-by=kubeast` | What Kubeast wrote for registered clusters: each one's kubeconfig, a store's authorization header |
| CustomResourceDefinition `modelconfigs.ai.kubeast.io` | The kind of AI models written as resources, and those resources |
| Namespace `kubeast` | Helm does not delete a namespace |

To remove all of it after `helm uninstall`:

```bash
kubectl delete namespace kubeast                  # the claim and the Secrets with it
kubectl delete crd modelconfigs.ai.kubeast.io     # every ModelConfig with it
```

- The database's volume goes with its claim unless its StorageClass keeps volumes (`reclaimPolicy: Retain`); then delete the PersistentVolume as well.
- Secrets you made yourself (`secrets.existingSecret`, `auth.signingKey.existingSecret`) and an external database are not touched.
- With the node shell on, each cluster it was used on keeps the namespace `kubeast-node-shell` ([cluster requirements §9](cluster-requirements.md#9-node-shell)).
- Docker: `--uninstall` deletes the containers and the database volume. `.env` in the checkout, with the passwords and keys, stays until you delete it.

---

## First setup after installation

### 1. Access

- **NodePort**: `http://<node-IP>:30333`
- **Port-forward**: `kubectl -n kubeast port-forward svc/gateway 8000:8000` → `http://localhost:8000`
- **Docker**: `http://localhost:8000`

### 2. Find the admin password

The initial admin password is **generated randomly at install time** (when `admin.password` is left empty), and **the install script prints it on screen when it finishes**.

```text
  Sign in
    ID            admin
    Password      KhHAm7GGGvXiT9ysnOiV     ← shown right in the install output
```

If you missed the output, you can look it up again at any time.

```bash
# K8s / Helm — prints the password itself (bash, zsh or PowerShell)
kubectl -n kubeast get secret kubeast-secrets -o go-template='{{.data.DEFAULT_ADMIN_PASSWORD | base64decode | println}}'

# Docker — DEFAULT_ADMIN_PASSWORD in the .env file
grep DEFAULT_ADMIN_PASSWORD .env
```

To set the password yourself, pass `--set admin.password=<your-password>` at install time.

#### Locked out of the admin account

If the admin password was changed and lost, the account is locked after failed sign-ins, or it lost the Admin role, run `reset-admin` where auth-service runs. It sets the account back to the password above (the Secret's `DEFAULT_ADMIN_PASSWORD`, or `.env` for Docker), gives it the Admin role, clears its locks and ends its sessions; a deleted admin account is created again. It prints no password and leaves an audit row (`user.account.recover`).

```bash
# K8s / Helm
kubectl -n kubeast exec deploy/auth-service -- /app/server reset-admin

# Docker
docker compose exec auth-service /app/server reset-admin
```

`--email <account>` recovers another account than `admin`; an account the provider made gets the Admin role and its locks cleared but no password, and still signs in through the provider, since the password form refuses it (only the `admin.email` account signs in with a password whatever made it), and the command's last line says so in place of the password line. When the provider made the `admin.email` account, the Account page shows it no Change password, so the last line names `POST /api/v1/auth/change-password` for changing the password. To use a new password instead of the generated one, change it first (`helm upgrade … --reset-then-reuse-values --set admin.password=<new>`, or `DEFAULT_ADMIN_PASSWORD` in `.env`), restart auth-service (`kubectl -n kubeast rollout restart deploy/auth-service`, or `docker compose up -d auth-service`), then run `reset-admin`.

### 3. Log in and connect a cluster (Connect your cluster)

Log in with the `admin` account first. If no cluster is registered, you are taken to the `/setup` wizard right after login (the wizard and its API require admin permission). **Change the password right after logging in.**

- **In-cluster** — automatically connects the cluster Kubeast runs in, with its ServiceAccount permissions. Connect that cluster this way: Kubeast then knows it is the one it runs on and [limits its own namespace to global admins](cluster-requirements.md#who-reaches-kubeasts-own-namespace). A kubeconfig of the same cluster is recognized by its `kube-system` UID as well. A cluster is registered once: a second entry for it, in-cluster or by a kubeconfig, is refused with the name it has. A kubeconfig's UID is read with that kubeconfig's own credential, so it needs `get` on the `kube-system` Namespace, which the ClusterRole `kubeast-impersonator` gives ([Cluster requirements](cluster-requirements.md) §1). When the UID cannot be read, the checks are skipped: the kubeconfig is registered without a UID, a second entry for its cluster is not refused, and a new kubeconfig for a registered cluster is refused for pointing at another cluster only when both UIDs were read.
- **External** — registers another cluster's kubeconfig (multi-cluster).
  - If you leave the API server address empty, the address actually used during the connection check is filled in.
  - For a cluster registered without an address, the connection test in **Admin > Clusters** fills it in.

**A role on the cluster Kubeast runs on is Kubernetes access to that whole cluster**: Write acts with `edit` in every namespace and Admin as `cluster-admin`.
The Kubeast app keeps its own namespace, which holds the sign-in key and the other clusters' credentials, to global admins, but someone using Kubernetes directly has to be stopped with RBAC ([details](cluster-requirements.md#who-reaches-kubeasts-own-namespace)).

**Cluster requirements**: Kubeast installs nothing on the clusters you register.
Each cluster must already have the permissions (RBAC). Features such as graphs, cost and policy reports read that cluster's metrics-server, Prometheus, OpenCost, Kyverno, etc.

- [docs/cluster-requirements.md](cluster-requirements.md) lists what each feature needs, how to find it, check commands and examples.
- Example values are in `deploy/examples/target-cluster/`.
- `scripts/render-target-rbac.sh` renders the permissions for registered clusters.

**EKS clusters** authenticate with IAM.
The k8s-service and tool-server images include `aws-iam-authenticator`, so the kubeconfig uses the exec plugin instead of static credentials.

- The Kubeast pod's IRSA role (`aws.irsaRoleArn` in `values.yaml`) assumes the target role given in `-r` (AssumeRole).
- The target cluster's access entry maps that role to a Kubernetes group.
- The group permissions are in `helm/kubeast/files/impersonation-rbac.yaml`.

```yaml
users:
- name: kubeast
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1beta1
      command: aws-iam-authenticator
      args: ["token", "-i", "<cluster-name>", "-r", "arn:aws:iam::<account>:role/kubeast-target"]
      interactiveMode: Never
```

The exec command of a registered kubeconfig must be on the allow list (`multicluster.execCommands`, default `aws-iam-authenticator`).
Static key env vars such as `AWS_ACCESS_KEY_ID` are rejected.

### 4. Enable AI

To enable the AI assistant, register an API key for OpenAI, Anthropic, Gemini or another provider in **Admin > AI Models**.

The model dropdown shows the models the provider reports for that key and address:

- For Anthropic, ai-service calls `GET /v1/models`.
- For the others (OpenAI, Gemini, Ollama and OpenAI-compatible gateways), it calls `GET {base_url}/models`.
- The API behind it is `POST /api/v1/ai/model-configs/models` (admin only), with the same key and address rules as the connection test.
- Embedding, speech and image models are left out.
- If there is no key or the list cannot be fetched, the built-in list is shown with the reason. "Custom model name" also works.
- The browser does not call anything outside Kubeast. So even on an internal network, you get the list from the address in that setting (an internal gateway, Ollama).

A model's address follows one rule:

- It must be a public address. A host that resolves to a private address needs to be in `ai.baseUrlAllowedHosts`. A cloud metadata address is refused even for a host on that list.
- The rule runs when a setting is saved, tested and used, and again each time a connection opens, on the addresses that connection will use. So a name that resolves to something else by then gets nothing sent to it.
- The chat then says the address was refused, without naming it. **Test** and the model dropdown's note say which address and whether the list can help.
- It does not apply to a provider's built-in address (a setting with no `base_url`) or to the chart's `ai.baseUrl` when no setting is stored.
- With a proxy in ai-service's environment (`HTTP_PROXY`, `HTTPS_PROXY`), the proxy resolves the model's name, so the check when a connection opens does not run. A host under `NO_PROXY` connects directly, and it does.

To use only the console without AI, install with `ai.enabled: false`:

- ai-service, tool-server and the ModelConfig controller are not deployed.
- A new install has no CRD either. An install where AI was turned on and then off keeps the CRD and ModelConfigs.
- The gateway's `/api/v1/ai` returns JSON 503.
- The UI hides AI chat, the floating assistant, the AI admin pages and the MCP guide (`ai.enabled` in `/api/v1/cluster/features`).

When AI is on, ai-service keeps idle memory low: it loads the provider SDK only when it first creates a model client, and the MCP SDK only when `mcp.enabled` is on.

Anthropic (provider `anthropic`) is called through the Messages API (`/v1/messages`), not an OpenAI-compatible address.
The code is in `app/services/anthropic_messages.py`, and responses are converted to the same shape as other providers.

- **Sampling values**: `temperature`, `top_p` and `top_k` are not sent to Claude 4.7 and later models (including models whose version cannot be read from the name) — those models return 400 for anything other than the defaults.
- **thinking**: follows the model default (on by default for the Claude 5 family).
  - Between tool calls, the turn's thinking blocks are sent back as is (an API requirement).
  - Thinking tokens also count toward `max_tokens`, so for the Claude 5 family (including models with no version in the name) 4,096 is added to the caller's `max_tokens`. This is only a cap: you are billed only for what is used.
- **Prompt cache**: automatic caching (`cache_control`) is on by default. Turn it off with the model setting option `prompt_cache: false`. Input tokens in usage are the total input, including tokens read from the cache.
- Keep the key in `ANTHROPIC_API_KEY` (or `KUBEAST_AI_KEY_*`) as before. If the old compatible address (`https://api.anthropic.com/v1/`) is in base_url, it still works.

**Azure OpenAI (provider `azure`, CRD `azureopenai`)** uses only Azure's **v1 API** (since 2025-08, OpenAI-compatible, no dated `api-version`).
**Not yet verified against a real account**: connection and chat use the same call code and were checked only against a fake server and OpenAI-compatible servers.

- **Address**: `https://<resource>.openai.azure.com/openai/v1/` (`…services.ai.azure.com/openai/v1/` or a gateway address such as API Management also works). It cannot be left empty, so the key does not go anywhere else.
- **Model field**: the **deployment name**, not the model name (Azure AI Foundry → Deployments). There is no provider model list; type the name in.
- **Key**: kept in a `KUBEAST_AI_KEY_*` variable, it is sent as both the `Authorization: Bearer` header and the `api-key` header.
- **Not supported**: the old per-deployment address (`…/openai/deployments/<deployment>`) and dated `api-version`. Saving and the connection test reject them and point to the v1 address. Entra ID token authentication is not available yet either.
- **Private Link**: for resources that resolve to a private address through Private Link, add that host to `ai.baseUrlAllowedHosts`.
- **CRD**: put the v1 address in `spec.baseURL` and the deployment name in `spec.model`. The CRD has no `azureOpenAI` block, so the API server does not keep one.

**A ModelConfig's provider** (`spec.provider`) is one of `openai`, `anthropic`, `azureopenai`, `gemini`, `ollama` and `claude-code`.

- The API server refuses `bedrock`, `geminivertexai` and `anthropicvertexai`. It took them before, but Kubeast had no code that calls them.
- For those models, use an OpenAI-compatible endpoint: the provider's own where it offers one, or a gateway such as LiteLLM in front of it. Set provider `openai` with the address in `spec.baseURL` and the variable that holds the gateway's key in `spec.apiKeyEnv`, or provider `custom` in **Admin > AI Models**.
- LiteLLM refuses with 400 ("does not support parameters") a parameter the model behind it does not take, such as `temperature` on a reasoning model, and with 400 ("does not support temperature=0.7") a value other than the one the model takes, such as on a Claude model that takes only `temperature=1`. Kubeast then leaves it out, sends the call again and leaves it out from then on, in each ai-service pod until it restarts. With `drop_params: true` under `litellm_settings` in the proxy's config, LiteLLM drops such parameters itself and refuses no call.
- A ModelConfig stored with one of them before the upgrade stays, and the controller no longer syncs it. `kubectl get modelconfigs -A` shows each one's provider. Change its `spec.provider` or delete it; deleting it also removes its setting from **Admin > AI Models**.

**The key variable** of a setting in **Admin > AI Models** and on the setup page names the ai-service variable that holds its key. **Custom / Other** offers none: name a `KUBEAST_AI_KEY_<NAME>` variable of `ai.apiKeysSecret`. A setting of `custom`, or of another provider with a `base_url`, never gets `OPENAI_API_KEY`: with no key variable it is called with no key, which a gateway or a local server that takes none answers, and a key variable that holds nothing in ai-service refuses the setting with that variable's name. A refused call of a setting sent no key says that the setting names no key variable. Only an `openai` setting uses `OPENAI_API_KEY` when it names no key variable or one that holds nothing, and only while it sends to OpenAI's API (no `base_url`, or `https://api.openai.com` or a host under it); the setting of another provider never gets it. An `openai` setting given another `base_url` through the API or a ModelConfig is refused until it names the variable that holds that endpoint's key (`OPENAI_API_KEY` itself where that endpoint should have it). An `ollama` setting is then called with no key, and refused as `custom` is when its key variable holds nothing; a setting of a provider that needs a key (`anthropic`, `gemini`, `google`, `azure`) is refused until its key variable holds the key. **Test** and **Create** (or **Update**) wait until a provider that needs a key has a variable named.

**A setting saved through the API** (`POST` and `PATCH /api/v1/ai/model-configs`) names one of those providers, `azure`, `google` (Gemini) or `custom`. A new setting for another OpenAI-compatible endpoint uses `custom` with its `base_url`.

- A setting with no `base_url` goes to its provider's own address. **Test**, the model dropdown and the chat use the same one.
- `custom` and any other provider need a `base_url`, which is called as an OpenAI-compatible endpoint. A setting made before 0.8.0 with another provider and a `base_url` works as it did.
- Without a `base_url`, `custom` or another provider is refused with 400. Before 0.8.0 the chat of such a setting went to OpenAI's address, and **Test** of `groq`, `deepseek`, `mistral`, `together` or `fireworks` went to that provider.
- A setting stored that way before the upgrade stays in the list. The chat and **Test** refuse it and send nothing. It can be turned off or deleted; any other change needs a `base_url` or one of the providers above.
- **Test** of a Gemini setting with a `base_url` calls that address as the chat does, through its OpenAI-compatible API.
- **Test** of a Gemini setting with no `base_url` asks Google's own API (`generateContent`) for a short answer without tools, while the chat calls Google's OpenAI-compatible address with tools. A **Test** that passes shows that the key and the model name are taken; the first chat answer that calls a tool shows the rest.

**Other OpenAI-compatible providers** are set up as provider `custom` with their address as `base_url`, and their key:

| Provider | `base_url` |
| --- | --- |
| Groq | `https://api.groq.com/openai/v1` |
| DeepSeek | `https://api.deepseek.com` |
| Mistral AI | `https://api.mistral.ai/v1` |
| Together AI | `https://api.together.ai/v1` |
| Fireworks AI | `https://api.fireworks.ai/inference/v1` |
| A LiteLLM proxy in this cluster | its Service, such as `http://litellm.<namespace>.svc:<port>` |

- **Test** sends a tool with its question, so a model that does not take tools fails **Test**, as it would fail in the chat.
- A thinking model that answers with `reasoning_content` or `reasoning` (DeepSeek's thinking mode, Together's thinking models) gets that text back in the next requests of a tool loop, as those providers ask.
- A LiteLLM proxy in the cluster has a private address: list its host in `ai.baseUrlAllowedHosts`, and with `networkPolicy.enabled` its address and port in `networkPolicy.allowExternalEgressCIDRs` (on EKS VPC CNI, the Service's cluster IP; [Cluster requirements §15](cluster-requirements.md#outbound-connections-of-the-ai-services)).
- **Not yet verified against these services**: the addresses are from each provider's documentation, and the calls were checked against fake servers only.

**An OpenAI-compatible endpoint** (`custom`, or another provider with a `base_url`; not a provider's own API) gets these changes:

- DeepSeek's thinking mode, on by default, asks for the reasoning of every earlier answer back in a request with tools. Kubeast keeps no reasoning past its turn, and the reads an alert investigation makes before the model's first call have none. When the endpoint refuses such a request with a 400 that asks for it back, Kubeast sends it again with `{"thinking": {"type": "disabled"}}`. From then on, in each ai-service pod until it restarts, that endpoint's requests with tools go with thinking off where an earlier answer has no reasoning: a conversation's second question on, and every alert investigation. Options that name `thinking` are sent as they are.
- A 422 whose `detail` names a parameter in `loc` (a schema check, as Mistral answers a field it does not take) is read as a 400 that names it: the parameter is left out, the call is sent again and later calls leave it out.
- The reads an alert investigation makes before the model's first call go with ids of nine letters and digits (`kstep0001`), and an assistant message with tool calls and no text has `content` null, as Mistral's API reference allows. The chat sent null already.
- An answer whose `content` is a list of parts, as Mistral's thinking models give, is read for its text parts. Thinking parts are not shown or saved.
- A model that writes a tool call as JSON in its text (`{"name": …, "arguments": …}`) instead of `tool_calls` gets no tool run from it. The chat holds back an answer that starts with `{` until it has it whole, and when it is one call to an offered tool, the chat and the alert investigation end with an error saying the model wrote a tool call as text. Choose a model that returns its tool calls in `tool_calls`. Any other answer that starts with `{` is shown whole when it ends.
- A model that refuses `tool_choice`: the alert investigation sends the call again without it, as the chat does.

**Using a Claude subscription (provider `claude-code`, personal use)** lets you chat with the `claude setup-token` value of a Claude Pro/Max subscription instead of an API key.
Only Claude Code accepts subscription tokens, so ai-service starts Claude Code for each model call (Claude Agent SDK, `app/services/claude_code.py`).
The tools Claude Code calls are handled inside this process by the chat's tool code.
So these are the same as on the API key path: the tool list, approval cards for write tools, masking, and the `ai.tool.call` and `ai.chat.complete` audit records (provider `claude-code`).

- Turn it on **only in an install you use alone**. Anthropic's terms limit a subscription to personal use. Do not put it in a Kubeast used by a team or by multiple users. The admin screen shows the same warning when you pick this provider.
- **How to turn it on**: ① On your own PC, create a token (valid for 1 year) with `claude setup-token`, put it in `ai.claudeCodeOAuthToken` (or the `CLAUDE_CODE_OAUTH_TOKEN` key of `apiKeysSecret`), and roll out with `ai.providers.claudeCode.enabled: true`.
  - With this value on, ai-service switches to an image that contains Claude Code: the `<version>-claude-code` tag of the same version, about 250 MB larger. The default image does not have it.
  - For an image you build yourself, build with `--build-arg WITH_CLAUDE_CODE=true` and set `ai.providers.claudeCode.imageTagSuffix: ""`.
  - ② In **Admin > AI Models**, pick "Claude subscription"; the variable name is filled in as `CLAUDE_CODE_OAUTH_TOKEN`.
  - Save after the connection test.
  - If it cannot be used yet on this install (the value is off or the image has no Claude Code), it appears dimmed as "Not set up" in the list. Picking it shows the reason first and blocks the Test and Save buttons.
- **Isolation**:
  - Each run gets a temporary HOME and config directory and no Claude Code built-in tools (Bash, files, web). It reads no settings files or CLAUDE.md.
  - All environment variables ai-service received are overwritten with empty values, except path, proxy and CA variables. So model keys and DB addresses are not passed on.
  - The token goes only as `CLAUDE_CODE_OAUTH_TOKEN`.
  - Claude Code receives every prompt as written.
- **Rules**:
  - Only claude-code can use `CLAUDE_CODE_OAUTH_TOKEN`, and claude-code does not accept base_url or other providers' key variables.
  - On an install where it is off, saving a new claude-code setting is rejected with 400, and the connection test shows the reason.
- **Limits**: a chat turn needs a slot under two limits, taken in this order.
  - `maxConcurrent` (default 2) is per ai-service server: how many Claude Code processes one server runs at once, which sets its memory.
  - `maxConcurrentTotal` (default 0, which means the same number as `maxConcurrent`) is for the whole install: every ai-service replica shares it through the database, so the subscription's use stays within it however many servers run. With 2 per server and 3 servers, 6 turns run at once only when `maxConcurrentTotal` is 6 or more.
  - A server that stops holding a slot (a crash, a node lost) frees it by itself after 60 seconds.
  - The slots are rows of the `claude_code_slots` table in the database (lane, slot, owner, heartbeat_at). A row names no person and no conversation: its owner is the ai-service pod's name followed by 12 random hex characters, new for each run.
  - A run whose server could not refresh its slot for 60 seconds (the database did not answer) loses the slot to the next taker and still finishes. Until it ends the install runs one more than `maxConcurrentTotal`; `maxConcurrent` on each server still holds.
  - One turn is capped at `turnTimeoutSeconds` (default 300 seconds) and `maxTurns` (default 10 model calls).
  - A chat turn that stops at `maxTurns` is followed by one more run without tools, which answers from what the tools returned. That run takes a slot and has `turnTimeoutSeconds` of its own.
  - Each turn starts one Claude Code process (up to about 300 MB). While the provider is on, ai-service's memory limit is the larger of `resources.aiService.limits.memory` (default 1Gi) and `ai.providers.claudeCode.memoryLimit` (default 2Gi: the service and 2 chat processes with the investigator's). Raise `memoryLimit` with `maxConcurrent`, about 300 MB for each more; `""` leaves the limit as `resources.aiService.limits.memory` sets it.
- **Waiting**: a turn whose slot is not free waits up to `queueWaitSeconds` (default 60).
  - Meanwhile AI Chat and the floating chat show "Waiting for a turn — another question is running".
  - Past that the answer ends with "Claude Code is busy; ask again in a moment."
  - The run after `maxTurns` waits in the same queue. What was read stays on screen, and no waiting line is drawn for it. When no slot comes in time or it does not start, the answer keeps what was read and ends by saying that Claude Code was busy or did not start and to ask again.
  - Stop leaves the queue at once, and the turn takes no slot.
- **Alert → AI investigation** also runs on this provider.
  - Investigations use one slot per server separate from chat (the investigator runs one at a time) and outside `maxConcurrentTotal`, so chat does not wait during an investigation. With 3 servers, up to 3 investigations run at once.
  - With investigation on, up to `maxConcurrent` + 1 Claude Code processes therefore run on a server.
  - The step cap is `maxSteps`, the same as with an API key. The last step is a report without tools.
- **Not supported**: provider model list (built-in list or type the name in).
