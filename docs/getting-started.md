**English** | [한국어](ko/getting-started.md)

# Installation and first setup

## Quick start

You can install Kubeast without a local build. GitHub Container Registry (ghcr.io) hosts the public Helm chart and all component images.
Public packages have no anonymous pull rate limit.

Use the released chart at `oci://ghcr.io/junginho0901/charts/kubeast` to get the matching image versions. The repository's `helm/kubeast` chart uses development image versions that differ from the release.

### Option 1. Install script (a K8s cluster that is already running)

Download the tagged install script and review it before running it. Running it with `curl | bash` skips that review.

```bash
curl -fsSLo install.sh https://raw.githubusercontent.com/junginho0901/Kubeast/v0.9.3/install.sh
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
bash install.sh --version 0.9.3
```

> Prerequisites: `kubectl`, `helm`, and a reachable Kubernetes cluster.

### Option 2. Using Helm directly

```bash
helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.3 \
  --namespace kubeast --create-namespace \
  --set ai.openaiApiKey=$OPENAI_API_KEY     # optional: can also be registered in the UI later

# Lightest: console, management and audit only, without AI or cache (6 pods, docs/architecture.md "Resource usage")
helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.3 -n kubeast --create-namespace \
  -f https://raw.githubusercontent.com/junginho0901/Kubeast/v0.9.3/helm/kubeast/values-minimal.yaml
```

#### On EKS, with your own sign-in and database

[`values-eks.yaml`](../helm/kubeast/values-eks.yaml) is an example to edit for a team install on EKS: sign-in through your identity provider (OIDC), the database on RDS, passwords and keys in Secrets you make, and AWS access through IRSA. It comes with 0.9.0.

1. Create the namespace (`kubectl create namespace kubeast`), then make the Secrets in it, and the IAM roles, that the comment at the top of the file lists.
2. Download the file and replace every `<...>`:

   | Value | What to write |
   |---|---|
   | `auth.oidc.issuerUrl`, `redirectUrl`, `allowedDomains` | Your provider's address, Kubeast's address, your email domain ([Single sign-on](oidc.md)) |
   | `auth.oidc.roleMapping` | The provider's groups for Admin and Member |
   | `auth.oidc.clusterGroupMapping` | `<group>=<cluster id>:Read`. A Member whose groups give no cluster signs in and sees none. A group has one line here, and the last one counts: for more clusters use another group, or groups named `kubeast:cluster:<cluster id>:Read`. The cluster `/setup` registers has the id `default`; the API key form of your account shows every cluster's id beside its name |
   | `aws.region`, `serviceAccounts.*.annotations` | The region and the two IAM roles |
   | `gateway.allowedOrigins` | Kubeast's address |
   | `gateway.trustedProxies` | Address ranges of the load balancer or the Ingress controller's pods, so that the audit log shows the person's address |

3. Write `DATABASE_URL` in the `kubeast-app` Secret whole, in this form. Keep `+asyncpg`: without it ai-service does not start. URL-encode special characters of the password. The chart does not read `postgresql.sslMode` when you bring that Secret yourself.

   ```text
   postgresql+asyncpg://<user>:<password>@<RDS address>:5432/<db>?sslmode=verify-full&sslrootcert=/etc/kubeast/db-ca/ca.crt
   ```

4. Install:

   ```bash
   curl -fsSLo values-eks.yaml https://raw.githubusercontent.com/junginho0901/Kubeast/v0.9.3/helm/kubeast/values-eks.yaml
   # edit values-eks.yaml, then
   helm install kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.3 \
     -n kubeast --create-namespace -f values-eks.yaml
   ```

The gateway is a ClusterIP Service: put your load balancer or Ingress, with its certificate, in front of it.

### Option 3. Docker Compose (single host, no cluster)

```bash
git clone --branch v0.9.3 --depth 1 https://github.com/junginho0901/Kubeast.git
cd Kubeast

./install-docker.sh
#   --port 9000                             # Gateway port (default 8000)
#   --uninstall                             # remove containers + volumes
```

Once the sign-in service responds, the script prints the address and admin password.

- After signing in, enter the kubeconfig for the cluster you want to manage on the Setup page.
  - The containers must be able to reach the API server address in the kubeconfig. From inside a container, `127.0.0.1` and `localhost` point back to that container, including when you use kind or minikube.
  - For kind, paste the output of `kind get kubeconfig --internal --name <cluster>`. Connect each container that needs the cluster to the kind network. Run `docker network connect kind <project>-auth-service-1` for auth-service and do the same for `k8s-service` and `tool-server`. Here `<project>` is the Compose project name, the checkout directory name in lower case: with the clone above the container is `kubeast-auth-service-1`.
- Compose publishes only the gateway port. Use `docker compose exec` to reach the other services.
- You can rerun the script, for example to change `--port`. It preserves the passwords and keys in `.env` because the database volume still uses the password it was created with.
- Compose allows each Kubeast service 35 s to shut down when you run `docker compose stop` or replace its container with `up` and a new image. This `stop_grace_period` matches the chart default for a pod with `podShutdown.preStopSeconds: 5` and no terminal drain. Under Compose, k8s-service skips the drain because its replacement starts only after the old container stops. There is no other server to take over its terminals. PostgreSQL and Redis get 30 s, the Kubernetes default. Docker's own 10 s default would interrupt a Kubeast service during shutdown and could interrupt PostgreSQL.

`docker-compose` pulls the published images for the tag you checked out. To use a different version, set `KUBEAST_TAG`.
To build from source:

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

### Upgrade

Choose the guide for your upgrade. Each one covers what to check beforehand, what will change and how to roll back. [Upgrading from 0.9.x to 0.9.3](upgrade-0.9.3.md), [Upgrading from 0.9.x to 0.9.2](upgrade-0.9.2.md), [Upgrading from 0.9.0 to 0.9.1](upgrade-0.9.1.md), [Upgrading from 0.8.5 to 0.9.0](upgrade-0.9.0.md), [Upgrading from 0.8.4 to 0.8.5](upgrade-0.8.5.md), [Upgrading from 0.8.3 to 0.8.4](upgrade-0.8.4.md), [Upgrading from 0.8.2 to 0.8.3](upgrade-0.8.3.md), [Upgrading from 0.8.1 to 0.8.2](upgrade-0.8.2.md), [Upgrading from 0.8.0 to 0.8.1](upgrade-0.8.1.md), [Upgrading from 0.7.9 to 0.8.0](upgrade-0.8.0.md), [Upgrading from 0.7.8 to 0.7.9](upgrade-0.7.9.md) or [Upgrading from 0.7.7 to 0.7.8](upgrade-0.7.8.md).
Upgrade one release at a time, as the [Support policy](support-policy.md#upgrading) says; it also says which releases get fixes.

```bash
helm upgrade kubeast oci://ghcr.io/junginho0901/charts/kubeast --version 0.9.3 \
  -n kubeast --reset-then-reuse-values
```

Use `--reset-then-reuse-values` to keep your overrides and pick up the new release's defaults. `--reuse-values` keeps the old defaults, omits newly added values and keeps the old image versions. The chart stops that upgrade, displays a hint and leaves the release unchanged.

A values file copied from `helm show values` on 0.7.7 or later triggers the same check. Files copied from 0.7.6 or earlier have no `chartVersion`. Starting in 0.7.8 the chart detects those files by their old release tag in `global.imageTag`. Leave `chartVersion` and `global.imageTag` out of your values file. A `global.imageTag` for an image you built yourself is allowed if it differs from a release tag of the form `vX.Y.Z`.

If the new release no longer reads a value you set, the upgrade stops and reports its replacement. Remove the obsolete value from your file.

Upgrading to 0.7.8 renames custom roles whose names map to another role's group, including a built-in group (for example `ADMIN` alongside `Admin`). Each becomes `<name>-renamed-<id>` and loses its cluster grants. The upgrade records each change in the audit log. See “Role names” in [Features](features.md) for follow-up steps.

Run the read-only query below against Kubeast's database before upgrading. For each role to be renamed, it shows the conflicting role in `same_group_as`. It also counts grants, restores of temporary grants, pending or approved access requests and account levels. If `same_group_as` is `Pending`, account levels move to the built-in `Pending` role. Otherwise they stay on the renamed role.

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

Since 0.8.1, `POST /api/v1/auth/login` and `POST /api/v1/auth/refresh` return `{"user": …}` without a token in the response body. The console needs no changes. A script looking for `access_token` there won't find one and will get a 401 on its next request. Read the session cookie from the `Set-Cookie` header or use an API key ([Security and audit](security-audit.md#sign-in)).

**The default model is `gpt-6-luna` from 0.7.8, in place of `gpt-4o-mini`.** OpenAI shuts down `gpt-4o-mini-2024-07-18` on 2027-01-14 and names `gpt-6-luna` as its replacement ([deprecations](https://developers.openai.com/api/docs/deprecations)).

- An upgrade leaves the model of every saved setting as it is, also the `default-openai` setting ai-service made from `ai.model` at its first start. Change it in **Admin > AI Models** before 2027-01-14.
- A gateway (LiteLLM and the like) answers only the model names it maps. Add `gpt-6-luna` there before a setting uses it.
- `gpt-6-luna` takes tools in Chat Completions only at `reasoning_effort: "none"`. Kubeast sends it on every call to the names `gpt-6-sol`, `gpt-6-luna`, `gpt-6.1-terra` and `gpt-5.6` (also Sol, Terra and Luna) on the OpenAI and Azure OpenAI providers. A setting that reaches `gpt-6-luna` under another name (a gateway alias, provider `custom`, an Azure deployment) gets a tool call that is refused with OpenAI's 400 "Function tools with reasoning_effort are not supported" (or its later wording that names `none`) again at `none` and sends `none` from then on, in each ai-service pod until it restarts ("AI assistant" in [Features](features.md)). A refusal worded otherwise is not sent again at `none`; whether Azure OpenAI and gateways use OpenAI's words has not been checked. To send it from the first call, put `"reasoning_effort": "none"` in that setting's options.
- An install with no saved setting and no `ai.model` of its own (a gateway at `ai.baseUrl` with no key) sends `gpt-6-luna` from the upgrade on. Map it on the gateway first, or set `ai.model` to a name the gateway maps.
- A values file of your own that sets `ai.model: gpt-4o-mini` (one copied from `helm show values` of 0.7.7, for example) keeps it. Change it before 2027-01-14.
- Docker Compose reads `OPENAI_MODEL` from `.env`, and `install-docker.sh` run again keeps the `OPENAI_MODEL` and `OPENAI_BASE_URL` already there. A `.env` written by 0.7.7 or earlier names `gpt-4o-mini`: change it before 2027-01-14. Like `ai.model`, it names the model only while no setting is saved.
- With `KUBEAST_TAG` set to v0.7.7 or earlier, keep `OPENAI_MODEL` at a model those images can use: they send no `reasoning_effort`, so every tool call to `gpt-6-luna` is refused.
- Price per 1M tokens: `gpt-6-luna` $0.10 input and $0.50 output, `gpt-4o-mini` $0.15 and $0.60. A request of more than 272K input tokens to `gpt-6-luna` is billed at twice the input and cached input prices and 1.5 times the output price, for the whole request. Reasoning tokens are billed as output ([pricing](https://developers.openai.com/api/docs/pricing), [model](https://developers.openai.com/api/docs/models/gpt-6-luna), [reasoning](https://developers.openai.com/api/docs/guides/reasoning), read 2026-11-15).

**From 0.8.1, auth-service signs tokens only with an RSA key of 2048 bits or more.** With a smaller key it stops at startup, and its log names the key file and its size (`… jwt_private.pem is a 1024-bit RSA key; auth-service signs tokens only with RSA keys of 2048 bits or more …`).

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
- If you upgrade first: on Kubernetes the new auth-service pod stops at startup, before it opens the database, and the old pod keeps serving, so its rollout does not finish until the key is replaced. The new pods of the other services refuse the tokens the old pod signs with that key (below), so nobody can use the console once those pods serve. Under Docker Compose auth-service stops and restarts, and nobody can sign in until the key is replaced or `KUBEAST_TAG` is set back.

**From 0.8.1, the secrets the services share are 32 bytes or more.** These are `AI_APPROVAL_SECRET`, `INTERNAL_API_TOKEN` and, with `features.alertInvestigation` on, `ALERT_WEBHOOK_TOKEN`. A service that reads a shorter one stops at startup, and its log names the variable and its length, never the value (`… INTERNAL_API_TOKEN is 20 bytes; Kubeast services start only with shared secrets of 32 bytes or more …`).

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
- If you upgrade first: on Kubernetes the new pods of those services stop at startup and the old pods keep serving, so their rollouts do not finish until the value is replaced. With `migrations.mode: job` and a short `INTERNAL_API_TOKEN`, the migration Job stops first (`kubectl -n kubeast logs job/kubeast-migrate`) and the upgrade fails there, before it changes the database or a workload. Under Docker Compose those services stop and restart until the value is replaced or `KUBEAST_TAG` is set back.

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

If you leave `admin.password` empty, the installer generates a random initial admin password. The install script prints it when it finishes.

```text
  Sign in
    ID            admin
    Password      KhHAm7GGGvXiT9ysnOiV     ← shown right in the install output
```

If you missed the output, you can look it up again at any time.

```bash
# K8s / Helm — prints the password itself (bash, zsh or PowerShell); an empty line means the Secret has no such key or its value is empty
kubectl -n kubeast get secret kubeast-secrets -o go-template='{{with .data.DEFAULT_ADMIN_PASSWORD}}{{. | base64decode}}{{end}}{{println}}'

# Docker — DEFAULT_ADMIN_PASSWORD in the .env file
grep DEFAULT_ADMIN_PASSWORD .env
```

With `secrets.existingSecret` set, as in the EKS example, the chart makes no `kubeast-secrets`: read `DEFAULT_ADMIN_PASSWORD` from your own Secret (`kubeast-app` in the example) with the same command and its name.

To set the password yourself, pass `--set admin.password=<your-password>` at install time.

#### Locked out of the admin account

If the admin password was changed and lost, the account is locked after failed sign-ins, or it lost the Admin role, run `reset-admin` where auth-service runs. It sets the account back to the password above (the Secret's `DEFAULT_ADMIN_PASSWORD`, or `.env` for Docker), gives it the Admin role, clears its locks and ends its sessions; a deleted admin account is created again. It prints no password and leaves an audit row (`user.account.recover`). That password is [temporary](configuration.md#temporary-passwords): the sign-in asks for a new one (with `admin.changeAtFirstSignIn: false` it is used as it is).

```bash
# K8s / Helm
kubectl -n kubeast exec deploy/auth-service -- /app/server reset-admin

# Docker
docker compose exec auth-service /app/server reset-admin
```

Use `--email <account>` to recover an account other than `admin`. For a provider-created account, the command grants Admin and clears its locks. It doesn't set a password because the account must still use the provider to sign in. The last line explains this in place of the password line.

The `admin.email` account can sign in with a password regardless of how it was created. If the provider created it, the Account page has no Change password option. The command's last line identifies `POST /api/v1/auth/change-password` for this case.

To use your own password instead of the generated one, first set it with `helm upgrade … --reset-then-reuse-values --set admin.password=<new>` or change `DEFAULT_ADMIN_PASSWORD` in `.env`. Restart auth-service with `kubectl -n kubeast rollout restart deploy/auth-service` or `docker compose up -d auth-service`, then run `reset-admin`.

### 3. Log in and connect a cluster (Connect your cluster)

Sign in with the `admin` account. The first sign-in asks for a password of your own before it lets you in (with `admin.changeAtFirstSignIn: false`, change the password immediately instead). If Kubeast has no registered cluster, it opens the `/setup` wizard after sign-in. Both the wizard and its API require admin permission.

- Choose **Use this cluster** for the cluster where Kubeast runs. It connects using its ServiceAccount permissions, recognizes its own cluster and [limits its own namespace to global admins](cluster-requirements.md#who-reaches-kubeasts-own-namespace).

  Kubeast also recognizes a kubeconfig for that cluster by the UID of its `kube-system` Namespace. Either registration method rejects a duplicate and reports the existing name. The kubeconfig credential needs `get` on the `kube-system` Namespace to read the UID. The `kubeast-impersonator` ClusterRole grants it ([Cluster requirements](cluster-requirements.md) §1). If Kubeast can't read the UID, it accepts the registration without a UID or duplicate check. When you replace a registered kubeconfig, Kubeast compares the two UIDs (for a cluster registered without one, it reads it with the stored kubeconfig) and rejects a different cluster. If it can't compare them, it asks before it replaces: the API answers 409 `cluster_not_compared` until the request has `accept_uncompared_kubeconfig: true`.
- Choose **Connect external cluster** to register another cluster using its kubeconfig.
  - If you leave the API server address empty, the address actually used during the connection check is filled in.
  - For a cluster registered without an address, the connection test in **Admin > Clusters** fills it in.

A role on Kubeast's own cluster grants Kubernetes access across that cluster. Write has `edit` in every namespace. Admin has `cluster-admin`. In Kubeast, only global admins can access the namespace containing the sign-in key and credentials for other clusters. Use Kubernetes RBAC to enforce the restriction for people who connect directly ([details](cluster-requirements.md#who-reaches-kubeasts-own-namespace)).

**Cluster requirements**: Kubeast installs nothing on the clusters you register.
Each cluster must already have the permissions (RBAC). Features such as graphs, cost and policy reports read that cluster's metrics-server, Prometheus, OpenCost, Kyverno, etc.

- [docs/cluster-requirements.md](cluster-requirements.md) lists what each feature needs, how to find it, check commands and examples.
- Example values are in `deploy/examples/target-cluster/`.
- `scripts/render-target-rbac.sh` renders the permissions for registered clusters.

EKS clusters use IAM for authentication. The k8s-service and tool-server images include `aws-iam-authenticator`, so the kubeconfig authenticates with the exec plugin instead of static credentials.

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

#### Connect your cluster: three ways

Whichever way you take, the cluster needs the RBAC of [Cluster requirements §1](cluster-requirements.md#1-permissions-rbac--every-target-cluster). The first two ways give it to you ready to apply.

1. **From a terminal, with a one-time code.** This way is off by default. Turn it on with `auth.clusterRegisterCodes.enabled` ([Configuration](configuration.md)), then:
   - In **Admin > Clusters**, open **Register cluster** and choose the **CLI** tab. Give the cluster a **Display name**, type the kubeconfig context if you want one in the command, and press **Make command**. The window shows a one-time code (`kbr_…`) once, and shows the command. Keep the window open.
   - Run it on a machine whose kubectl reaches the cluster: `KUBEAST_REGISTER_CODE=kbr_… bash kubeast-cluster-add.sh --url https://<kubeast> [--context <your-context>]`. The script comes from `https://<kubeast>/downloads/kubeast-cluster-add.sh`. The code is read from the environment, so it never appears in the process list. It needs bash, kubectl and curl, and the identity of the context must be allowed to create ClusterRoleBindings.
   - The script shows the context and server and asks before it changes anything (`--yes` skips the question, `--dry-run` prints the YAML and applies nothing). It applies the RBAC and a ServiceAccount token, sends the resulting kubeconfig to Kubeast and waits. A Role or RoleBinding of a namespace the cluster does not have (`viewerProxyServices`, `features.logFiles`, `customRoles`) is left out and named, with what does not work there; the script creates no namespace. If Kubeast cannot reach the address in your kubeconfig (a kind cluster's `127.0.0.1`), pass `--server <address Kubeast can reach>`.
   - The window then shows the **server host** the script sent. Check it is the cluster you meant, and press **Register this server**. Nothing is registered until an administrator does.
   - This way takes only a token kubeconfig. A kubeconfig with an exec plugin (EKS) is not accepted, so register an EKS cluster by the third way and external IAM. `--remove` deletes what the script made.
2. **By hand, with the RBAC from the window.** In **Register cluster**, choose **External**. The **Prepare the cluster** panel shows the RBAC and the credential for the cluster. Use **Copy** or **Download** (each tab, **RBAC** and **Credential**, has its own file) and apply them to the cluster with kubectl. Then build the kubeconfig and paste it into the window. When the panel says the chart does not render them (Docker Compose), run `scripts/render-target-rbac.sh` as [Cluster requirements §1](cluster-requirements.md#1-permissions-rbac--every-target-cluster) shows.
3. **Paste an existing kubeconfig.** If the cluster already has the RBAC, paste its kubeconfig into **Register cluster** > **External**. This is also the way for EKS with an exec plugin (see above).

After you register, open **Admin > Clusters** and press **Check** on the cluster's row. It asks the cluster whether each permission and each store (metrics-server, Prometheus, OpenCost, log and trace stores) is there, and shows the YAML that fixes a row ([Cluster requirements §1](cluster-requirements.md#1-permissions-rbac--every-target-cluster)). For the tools that fill the stores, [Target stack](target-stack.md) has values for each of them.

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

- **Sampling values**: Kubeast omits `temperature`, `top_p` and `top_k` for Claude 4.7 and later, including models whose names do not identify the version. These models return 400 for anything other than the defaults.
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

In **Admin > AI Models** and on the setup page, the key variable names the ai-service environment variable that holds the provider's key. **Custom / Other** has no preset. Enter a `KUBEAST_AI_KEY_<NAME>` variable from `ai.apiKeysSecret`.

A `custom` setting, or another provider with a `base_url`, never inherits `OPENAI_API_KEY`. With no variable named, Kubeast sends no key, which works for a gateway or local server that accepts unauthenticated requests. If the endpoint rejects that call, the message explains that the setting names no key variable. If you named a variable but it is empty in ai-service, Kubeast rejects the setting and names the variable.

Only an `openai` setting can fall back to `OPENAI_API_KEY` when its key variable is missing or empty, and only for OpenAI's own API (no `base_url`, or `https://api.openai.com` or a host under it). If you set a different `base_url` through the API or a ModelConfig, you must explicitly name the variable that holds that endpoint's key. You can name `OPENAI_API_KEY` itself if that endpoint should receive it.

For `ollama`, leaving the variable unnamed sends no key. As with `custom`, naming an empty variable causes Kubeast to reject the setting. For providers that require a key (`anthropic`, `gemini`, `google`, `azure`), the variable must contain the key. **Test** and **Create** (or **Update**) stay disabled until you name a variable for those providers.

**A setting saved through the API** (`POST` and `PATCH /api/v1/ai/model-configs`) names one of those providers, `azure`, `google` (Gemini) or `custom`. A new setting for another OpenAI-compatible endpoint uses `custom` with its `base_url`.

- A setting with no `base_url` goes to its provider's own address. **Test**, the model dropdown and the chat use the same one.
- `custom` and any other provider need a `base_url`, which is called as an OpenAI-compatible endpoint. A setting made before 0.8.0 with another provider and a `base_url` works as it did.
- Without a `base_url`, `custom` or another provider is refused with 400. Before 0.8.0 the chat of such a setting went to OpenAI's address, and **Test** of `groq`, `deepseek`, `mistral`, `together` or `fireworks` went to that provider.
- A setting stored that way before the upgrade stays in the list. The chat and **Test** refuse it and send nothing. It can be turned off or deleted; any other change needs a `base_url` or one of the providers above.
- **Test** asks one question the way the chat does: the same address and API (Google's OpenAI-compatible one for Gemini), the setting's options, extra headers and answer length, and a small tool. Ollama is asked for a short answer. A Gemini setting with no `base_url` that Google answers with 429 passes with a quota warning.
- A model that takes no tools fails **Test**, with the provider's own message. AI Chat and investigations send tools with their calls; the Optimization explanation does not, so such a model can still be saved and chosen for it.

**Other OpenAI-compatible providers** are set up as provider `custom` with their address as `base_url`, and their key:

| Provider | `base_url` |
| --- | --- |
| Groq | `https://api.groq.com/openai/v1` |
| DeepSeek | `https://api.deepseek.com` |
| Mistral AI | `https://api.mistral.ai/v1` |
| Together AI | `https://api.together.ai/v1` |
| Fireworks AI | `https://api.fireworks.ai/inference/v1` |
| A LiteLLM proxy in this cluster | its Service, such as `http://litellm.<namespace>.svc:<port>` |

- **Test** includes a tool in its question. Models without tool support fail the test just as they would fail in chat.
- For thinking models such as DeepSeek's and Together's, Kubeast returns `reasoning_content` or `reasoning` from the model's answer in subsequent requests in the same tool loop, as the provider requires.
- For an in-cluster LiteLLM proxy, allow its private host in `ai.baseUrlAllowedHosts`. If `networkPolicy.enabled` is on, also allow its address and port in `networkPolicy.allowExternalEgressCIDRs`. With EKS VPC CNI, use the Service's cluster IP ([Cluster requirements §15](cluster-requirements.md#outbound-connections-of-the-ai-services)).
- The addresses come from provider documentation. The calls were tested only against fake servers and haven't been verified against these services.

The following behaviour applies to OpenAI-compatible endpoints configured as `custom` or another provider with a `base_url`. It doesn't apply to a provider's own API.

- DeepSeek's thinking mode is on by default and requires requests with tools to include the reasoning from each earlier answer. Kubeast retains reasoning only for the current turn. The reads an alert investigation makes before its first model call have no reasoning either. If the endpoint returns a 400 requesting the missing reasoning, Kubeast retries with `{"thinking": {"type": "disabled"}}`. Until that ai-service pod restarts, it disables thinking for tool requests to the same endpoint whenever an earlier answer lacks reasoning. This applies from the second chat question onward and to every alert investigation. Explicit `thinking` options pass through unchanged.
- If a 422 response identifies a parameter in `detail` under `loc` (as Mistral does for an unsupported field), Kubeast handles it like a 400 naming that parameter. It retries without the parameter and omits it from later calls.
- Kubeast assigns nine-character alphanumeric IDs such as `kstep0001` to an investigation's reads before its first model call. An assistant message with tool calls and no text sends null in `content`, as Mistral's API reference allows. Chat already used null.
- When `content` contains a list of parts, as it does for Mistral's thinking models, Kubeast reads the text parts. It neither displays nor saves thinking parts.
- Choose a model that returns calls in `tool_calls`. Kubeast never executes a call written as plain JSON text (`{"name": …, "arguments": …}`). If a chat answer starts with `{`, chat buffers it until the answer is complete. If the text is a single call to an offered tool, chat and alert investigations end with an error explaining that the model wrote the call as text. Chat displays other answers starting with `{` in full when they finish.
- If a model rejects `tool_choice`, the alert investigation retries without it, just as chat does.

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
  - If the chart setting is off or the image lacks Claude Code, the list shows the provider dimmed as "Not set up". Selecting it explains why and disables Test and Save.
- **Isolation**:
  - Each run gets a temporary HOME and config directory and no Claude Code built-in tools (Bash, files, web). It reads no settings files or CLAUDE.md.
  - Each run gets empty values for the environment variables inherited by ai-service, except path, proxy and CA variables. This keeps model keys and DB addresses out of the Claude Code process.
  - The token goes only as `CLAUDE_CODE_OAUTH_TOKEN`.
  - Claude Code receives every prompt as written.
- **Rules**:
  - Only claude-code can use `CLAUDE_CODE_OAUTH_TOKEN`, and claude-code does not accept base_url or other providers' key variables.
  - If the provider is off, saving a new claude-code setting returns 400. The connection test explains why.
- A chat turn acquires slots under two concurrency limits, in this order.
  - `maxConcurrent` (default 2) limits the number of Claude Code processes one ai-service server runs at once. Use it to size the server's memory.
  - `maxConcurrentTotal` applies to the whole install. The default, 0, uses the value of `maxConcurrent`. The database coordinates slots across all ai-service replicas, so adding servers doesn't raise the subscription limit. With 2 slots per server and 3 servers, you can run 6 concurrent turns only if `maxConcurrentTotal` is at least 6.
  - A slot becomes available after 60 seconds if its server stops holding it, for example after a crash or node loss.
  - The `claude_code_slots` table stores lane, slot, owner and heartbeat_at. The owner is the ai-service pod name followed by 12 random hex characters generated for that run. Rows contain no user or conversation identifier.
  - If the database does not respond and the server cannot refresh a slot for 60 seconds, the next run can take the slot. The original run still finishes. Until then the install runs one more than `maxConcurrentTotal`, but each server still enforces `maxConcurrent`.
  - One turn is capped at `turnTimeoutSeconds` (default 600 seconds, 300 through 0.8.2) and `maxTurns` (default 20 model calls, the same as `ai.chat.maxSteps`, 10 through 0.8.2). The time limit covers a whole Claude Code run, including its model and tool calls. A run that exceeds it ends the answer with an error instead of the closing call below. A run that does not end holds its slot until then, so with `maxConcurrent` at 2 another question may end as busy after `queueWaitSeconds`.
  - When a chat turn reaches `maxTurns`, one more run answers from the existing tool results without calling tools. It occupies a slot and has its own `turnTimeoutSeconds`.
  - Each turn starts one Claude Code process, which can use about 300 MB. With the provider on, ai-service gets the larger of `resources.aiService.limits.memory` (default 1Gi) and `ai.providers.claudeCode.memoryLimit` (default 2Gi for the service, 2 chat processes and the investigator's process). If you increase `maxConcurrent`, add about 300 MB to `memoryLimit` per additional process. Setting `""` uses `resources.aiService.limits.memory`.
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
