**English** | [한국어](ko/oidc.md)

# SSO (OIDC) setup

Kubeast can sign people in with one OpenID Connect provider (Keycloak, Google, Entra ID, Okta, etc.).
To set up SSO, create a client with your provider, configure the chart, choose the first admin and map groups to roles.
For the chart values, see `auth.oidc` in [`helm/kubeast/values.yaml`](../helm/kubeast/values.yaml).

## 1. How it works

- Kubeast uses the authorization code flow with PKCE (S256) and stores the state, nonce and PKCE verifier in a signed cookie.
- Kubeast verifies the ID token's signature using the keys from discovery (`<issuerUrl>/.well-known/openid-configuration`). It also checks the issuer, audience (`clientId`), expiry and nonce.
- Since 0.8.1, auth-service ignores provider RSA keys shorter than 2048 bits. It logs `OIDC: an RSA key of the provider under 2048 bits is not used …` with the key's `kid` and size. If that key signed the ID token, sign-in fails with `oidc_token`.
- Kubeast rejects sign-in if `email_verified` is `false`. If you set `allowedDomains`, it accepts only addresses in those domains.
- At first sign-in, Kubeast creates an account without a password. If an account already has that email, the person signs in to the existing account.
- A password reset by an admin returns 400 for an account created by the provider. The account doesn't gain a password. This also applies to a self sign-up taken over by the provider (§5). The chart's `admin` account is an exception, as described below.
- A provider-created account can't sign in with a password, even one assigned by an admin reset in an earlier version. The user gets `Invalid credentials` (401), the same response as for a wrong password. The audit row records `single_sign_on_account`. The chart's `admin` account (`admin.email`) can use its password regardless of how the account was created. This keeps access available during a provider outage, including with `auth.passwordLogin: admin-only`. The address must match the stored address exactly. A provider account whose address differs only in case, for example because the provider lowercased its claim, is a different account.
- If `claims.email` points to a username claim and its value isn't an address, it can't identify a password-created account such as the chart's `admin`. Kubeast rejects that sign-in with `oidc_account_conflict`. Provider-created accounts and addresses supplied in any claim still sign in as before.
- Set `allowedDomains` if users can edit the provider claim mapped to `claims.email`. Kubeast trusts an address in any claim. The domain list limits which addresses it accepts.
- The audit log records `user.login.success` on success and `user.login.failed` with a reason code on failure (§6).

## 2. Common steps

1. **Register a client at the provider**:
   - web application (confidential)
   - redirect URI = `<Kubeast public URL>/api/v1/auth/oidc/callback`
   - scope `openid email profile`. If you use groups, put the group claim in the ID token (§4).
2. **The client secret as a Secret**

   ```bash
   kubectl -n <ns> create secret generic kubeast-oidc --from-literal=client_secret='<secret>'
   ```

   Then set `auth.oidc.existingSecret: kubeast-oidc`.
   To pass it as a value instead, use `clientSecret`; it then becomes `OIDC_CLIENT_SECRET` in `kubeast-secrets`.
   Installs that use `secrets.existingSecret` put `OIDC_CLIENT_SECRET` in that Secret or use `existingSecret`.
3. **Chart values**

   ```yaml
   auth:
     cookieSecure: true          # behind HTTPS. Without the cookie, sign-in fails silently
     oidc:
       enabled: true
       displayName: Company SSO  # text on the sign-in button
       issuerUrl: https://sso.example.com/realms/example
       clientId: kubeast
       existingSecret: kubeast-oidc
       redirectUrl: https://kubeast.example.com/api/v1/auth/oidc/callback
       allowedDomains: [example.com]
       defaultRole: Pending      # people with no mapped group
   ```

4. **Private CA** — if the provider's certificate is signed by an internal CA, put that CA in `customCAs` ([Add a trusted CA](operations.md#adding-trusted-cas-private-cas-tls-intercepting-proxies)). Without it, discovery fails with an x509 error and sign-in comes back with `oidc_provider`.
5. **First admin** — sign in with the chart's `admin` account (password: `DEFAULT_ADMIN_PASSWORD` in `kubeast-secrets`). Then, in Admin → User Management, change your own SSO account to Admin. If group mapping (§3) gives you Admin, this step is not needed.
6. **Reduce password sign-in** — once SSO works, set `auth.passwordLogin: "admin-only"` (only the `admin` account, as an emergency path when the provider is down) or `"off"`. `admin-only` opens the form to `admin.email` as written: an address that differs from it only in letter case gets `Password login is disabled` (403), also an account left from an earlier `admin.email` written in other letters, so sign in with `admin.email` as written (boot makes that account when none is stored so, and `reset-admin` recovers it).
7. **Check** — click the button on the sign-in screen, sign in at the provider and come back. If the app opens, you are done. On failure the address becomes `/login?error=<code>` and the auth-service log has `oidc: login failed` (§6).

## 3. Connecting roles

Kubeast permissions have two layers.

| Layer | Values | What |
| --- | --- | --- |
| Account level | Admin · custom role · Member · Pending | Admin = everything, Member = approved (permissions come from per-cluster grants), Pending = can sign in, the API returns 403 (waiting for admin approval) |
| Per-cluster grant | Read · Write · Admin (per cluster) | What the person can do on that cluster. The cluster RBAC is the final ceiling ([cluster-requirements §1](cluster-requirements.md)) |

Connect provider groups to both layers.

```yaml
auth:
  oidc:
    claims:
      groups: groups                       # name of the group claim in the ID token
    roleMapping:                           # <group>=<Admin|Member|custom role>
      - kubeast-admins=Admin
      - engineering=Member
    clusterGroupPrefix: "kubeast:cluster:" # a group named <prefix><cluster id>:<Read|Write|Admin> gives that grant
    clusterGroupMapping:                   # groups that cannot be named that way (Google group mail, Entra group ID)
      - platform@example.com=prod:Read
    syncRoles: true
```

- If several groups match, resolve account and cluster roles separately. Account levels take precedence in the order Admin, custom, Member, Pending. For a cluster, the order is Admin, Write, Read.
- With `syncRoles: true` and a group claim in the token, Kubeast syncs roles on every sign-in. If you remove a group at the provider, its permission disappears at the next sign-in. Kubeast uses `defaultRole` if no groups match.
- If the token has no group claim, as with Google, sign-in preserves the permissions an admin granted in the console.
- To scope permissions by namespace, use custom roles with `namespaces` in `auth.impersonation.customRoles`.
- The waiting-for-approval screen shows one of two messages:
  - On installs that sync roles from groups at every sign-in, it says "Ask an administrator to add you to a group there, then sign out and sign in again."
    This message applies when `syncRoles` is enabled and the provider sends a group claim, or when Google uses `googleGroups`. Check `roles_from_groups` in `GET /api/v1/auth/oidc/config`.
  - Otherwise it says "Once an administrator assigns your role, sign out and sign in again."

### Addons from groups

An addon is added on top of a person's role on one cluster and leaves the role as it is ([Features](features.md) "Addons"). `dashboard-write` is the only one. Groups can give it, so that someone who is Read on a cluster writes its dashboards. Both settings are empty by default.

Whoever can get into a group these settings name can write the dashboards of that cluster, if they hold a grant there. Name only groups that an administrator alone creates and fills, never one that people can create or join themselves.

```yaml
auth:
  oidc:
    clusterAddonGroupPrefix: "kubeast:addon:"  # a group named <prefix><cluster id>:<addon> gives that addon
    clusterAddonGroupMapping:                  # other group names; a group may be listed once per cluster
      - dev=alpha:dashboard-write
      - dev=beta:dashboard-write
```

- **With both empty**, single sign-on leaves addons alone: roles come from groups and an admin gives addons by hand. An addon still goes when single sign-on removes the grant it is on.
- **With either set and `syncRoles: true`**, the groups are what counts. Every sign-in that brings groups makes the addons of every grant of the person what the groups say, after the roles. An addon an admin gave by hand goes at the next sign-in unless a group gives it too.
- **Leaving a group takes effect at the next sign-in that brings groups**, as with roles. That sign-in ends the person's other sessions. Until then the person keeps what they had; to take it away now, an admin removes it by hand.
- A group gives nothing on a cluster where the person has no grant, on a grant limited to namespaces, or on a temporary grant past its end; auth-service logs a warning and the sign-in goes on. A temporary grant keeps its role and follows the groups for its addons.
- The chart refuses to render, and auth-service to start, with an entry that is not `<group>=<cluster id>:<addon>`, an unknown addon, a prefix that overlaps `clusterGroupPrefix` or `teamSync.prefix`, or a `teamSync.mapping` group under the prefix. A cluster id that is not registered is not refused: auth-service warns at start and skips it at sign-in.
- A group of the addon prefix is not a team. A group named in the mapping is a team or not as it would be without it.
- Each change is a `user.cluster_addon.set` audit row with the lists before and after and `via: oidc`. `addons_from_groups` in `GET /api/v1/auth/oidc/config` says whether groups are what counts, and `GET /api/v1/auth/admin/oidc/groups?email=` lists the addons a person's groups give, grant or not.

### Teams from groups

With `auth.oidc.teamSync.enabled` (off by default), every sign-in makes the person's groups their Teams. A team made this way is an SSO team: the Teams screen marks it, its members are the people the provider puts in the group, and it is used to share a dashboard with a team ([dashboards](dashboards.md)). Teams decide who sees a dashboard shared with them and nothing else: roles, cluster grants and tokens are not changed.

- **Which groups.** With `prefix` and `mapping` both empty (the default), every group in the groups claim is a team named by its value, except the groups of `roleMapping` and of the cluster grants (`clusterGroupPrefix`, `clusterGroupMapping`). With either set, only a group that starts with `prefix` (the team is the rest of the value) or is named in `mapping` (`"<group value>=<team name>"`) is a team. Use `mapping` when the value is not a name: an Entra group ID or a Google group email (written in lower case). A group value with no mapping is the team's name as it is. Every `mapping` entry must be `<group value>=<team name>` and a team name may be named once: the chart refuses to render otherwise, and auth-service started with such a value (`OIDC_TEAM_GROUP_MAPPING`) turns the sync off and logs why, since an entry it dropped would leave `mapping` empty and every group would be a team.
- **With Google groups, set a filter.** If you use `googleGroups`, set `prefix` or `mapping`: left empty, any group an employee made becomes a team and shows in the dashboard share list.
- **An empty filter shows every group name.** With `prefix` and `mapping` empty, every company group name becomes a team, and anyone who edits dashboards sees all of those names when sharing.
- **Fewer groups is better.** Have the provider send only the groups meant for Kubeast: a Keycloak client scope with a Group Membership mapper, Entra "Groups assigned to the application". With Keycloak's "Full group path" on, values look like `/a/b`; changing that setting changes every value, so every team is made again and the old ones lose their shares.
- **Limits.** If more than `maxGroups` (default 200, as Entra's token limit) groups are teams at one sign-in, that sign-in makes no new team and adds no membership, but the memberships the provider no longer sends are removed, and the audit row says `over_max_groups`; the sign-in itself goes on. A team name is at most 100 characters; a name two groups share is taken once. At most 1000 SSO teams exist.
- **When.** Only at an OIDC sign-in: a group a person left is a team they leave at the next sign-in. An API key keeps the person's teams from their last sign-in. Without the groups (no groups claim, or a failed Google lookup) nothing changes. A failed sync leaves the teams as they were and the sign-in goes on; the audit log has a `user.team.sync` row naming the teams entered and left (a `failure` row for a failure or a sign-in over the limit).
- **Only people the provider controls.** A group anyone can join becomes a team anyone can join: list only groups whose members an admin decides.
- **By hand.** An SSO team cannot be given to a person by hand, and cannot be renamed. An admin may delete it on the Teams screen, which asks first: the dashboards shared with it lose that share; the next sign-in of a member makes a new team and the old shares do not come back.
- **Google and Entra.** Google needs `googleGroups`; Entra's overage needs `entraGroups`. Both read their groups at sign-in and the same rules apply. `GET /api/v1/auth/admin/oidc/groups?email=` also lists the teams a person would get.

```yaml
auth:
  oidc:
    teamSync:
      enabled: true
      prefix: ""                    # empty with mapping empty = every group but the role and cluster groups
      mapping: ["3f1c0a52-0000-0000-0000-000000000000=platform"]
      maxGroups: 200
```

## 4. By provider

### Asking again who someone is

Before an API key is made or an MCP client is allowed, Kubeast asks a person who proved who they are more than `auth.recentSignInMinutes` ago ([Configuration](configuration.md)) to prove it again. With single sign-on, that is a round trip to the provider with `max_age=60` and the `prompt` of `auth.oidc.reauthPrompt`. If the provider sends `auth_time` through a client scope (Keycloak: `basic`), keep that scope.

| Provider | `auth.oidc.reauthPrompt` | What to know |
|---|---|---|
| Keycloak | `auto` (default: sends `login`) | Keep the client's `basic` scope: it sends `auth_time`. With Keycloak in front of another provider, set that identity provider's **Prompt** to `select_account`. With **Pass max_age** on, the sign-in fails when the upstream provider sends no `auth_time`. |
| Microsoft Entra ID | `auto` (default: sends `login`) | `auth_time` is an optional claim; add it in Token configuration. |
| Google | `auto` (default: sends `select_account`) | Google does not take `prompt=login` and sends no `auth_time`: choosing the account is the whole confirmation. |

As a last resort, `auth.recentSignInMinutes: 0` asks nothing.

### Keycloak

- Client: Client authentication on (confidential), Standard flow, Valid redirect URIs = the callback above, (advanced) PKCE method S256.
- Groups: a **Group Membership** mapper in a client-dedicated scope (or a default scope), with these settings:
  - Token Claim Name `groups`
  - **Full group path off**. When it is on, a `/` is prepended, as in `/kubeast-admins`, and the name does not match `roleMapping`.
  - Add to ID token on
- `issuerUrl`: `https://<keycloak>/realms/<realm>`.
- If Keycloak is open only on a port other than 443 (8443, etc.), add a NetworkPolicy rule for that address and port in `auth.oidc.egress`. By default, auth-service goes out only on 443 and 6443.
- Verified (2026-11-29, Keycloak 26.8.2) with e2e `oidc-keycloak.spec.ts` (`e2e/scripts/oidc-keycloak.sh up`), against a realm set up as above: [`deploy/kind/keycloak-realm.json`](../deploy/kind/keycloak-realm.json), with groups `sre`, `dev`, `viewer` and PKCE S256 required.
  - Groups map to the account level and cluster roles.
  - People without a group are Pending.
  - Moving someone to another group in Keycloak changes their cluster role at the next sign-in and records `user.cluster_role.set` (`via: oidc`).
  - Kubeast sign-out ends only the Kubeast session and leaves the Keycloak session. Signing in again in the same browser does not ask for the password.

### Google

- Google Auth Platform → Branding (User type **Internal**) → Clients → Web application, Authorized redirect URI = the callback above.
- `issuerUrl: https://accounts.google.com`, `allowedDomains: [<Workspace domain>]` (without it, any Google account gets a Pending account).
- **Google ID tokens have no groups.** Pick one of two:
  - An admin grants roles in User Management (default `defaultRole: Pending` → approval). `syncRoles` does not overwrite them.
  - `auth.oidc.googleGroups.enabled: true`: at sign-in, Kubeast reads the person's Workspace groups through the Admin SDK Directory API and uses only those that match the mapping.
    - The service account needs the Workspace admin role **Groups Reader** (no domain-wide delegation).
    - Its credentials are `credentials.json` in a Secret. With Workload Identity Federation there is no key; set `tokenAudience`.
    - Set `domain` to the Workspace domain.
    - Preview: `GET /api/v1/auth/admin/oidc/groups?email=<mail>`.
    - Google group names are mail addresses, so use `clusterGroupMapping`.

### Microsoft Entra ID

- App registration → Web redirect URI = the callback above, issue a client secret. `issuerUrl: https://login.microsoftonline.com/<tenant-id>/v2.0`.
- The group claim (Token configuration → groups claim) defaults to **group object IDs**, so write the IDs in `clusterGroupMapping` and `roleMapping`.
- A token holds up to 200 groups. For a person in more, Entra ID leaves the groups out and sends `_claim_names` and `_claim_sources` in their place (groups overage). Kubeast then refuses the sign-in with `oidc_groups_overage` (§6), whatever `syncRoles` says: without the groups, a first sign-in would get `defaultRole` and a stored account would keep the role and cluster grants its groups gave it before. With `auth.oidc.entraGroups.enabled` (off by default) Kubeast reads them from Microsoft Graph instead (below). Otherwise, where people are in many groups, use one of these:
  - Send only the groups assigned to the application: in the groups claim, choose **Groups assigned to the application** (`groupMembershipClaims: ApplicationGroup` in the manifest), and assign the groups you map to the enterprise application. Nested groups are not counted.
  - Use app roles instead of groups: define app roles on the app registration, assign them to users or groups, and set `auth.oidc.claims.groups: roles`. `roleMapping` and `clusterGroupMapping` then take the app roles' values.
- With `auth.oidc.entraGroups`, auth-service requests groups from Microsoft Graph when the ID token refers to them in `_claim_names`. It calls `POST https://graph.microsoft.com/v1.0/me/getMemberGroups` with the access token from that sign-in and uses the returned groups for `roleMapping`, `clusterGroupMapping`, `clusterGroupPrefix`, `clusterAddonGroupMapping` and `clusterAddonGroupPrefix`. If the token contains its groups, auth-service skips the Graph request.
  - The access token needs Microsoft Graph's delegated `User.Read`: add it to the scopes (`auth.oidc.scopes: [openid, email, profile, User.Read]`).
  - `securityGroupsOnly: true` (the default) asks for security groups only, as the groups claim's **Security groups** does; `false` asks for every group the person is in.
  - `graphUrl` is Microsoft Graph's address, another one for a national cloud. auth-service follows no redirect from it, so the token goes there only.
  - When Graph does not give the groups (an error, or no answer within 5 seconds), the sign-in is refused with `oidc_groups_overage`, as with the read off. The login rows say how the read went in `after.groups_lookup` (`microsoft graph ok: <read>, <mapped>`, or `failed:` and the reason).
- Accounts without a mailbox lack the `email` claim and get `oidc_no_email` at sign-in. To accept them, set `auth.oidc.claims.email: preferred_username` and list your tenant's domains in `allowedDomains`. This uses the user principal name (`name@<tenant domain>`) on every sign-in. If it differs from someone's mail address, that person signs in to a different account. Microsoft permits changes to this claim, so renaming a user in Entra ID creates a new account in Kubeast.

### Okta

- OIDC Web Application, Sign-in redirect URI = the callback above. `issuerUrl` is the authorization server you use (`https://<org>.okta.com/oauth2/default`, etc.).
- For groups, add a groups claim on the authorization server, include it in the **ID Token** and set it to **Always**. Without **Always** the claim goes only into tokens that ask for it, and people sign in with no groups (`defaultRole`).
- With the org authorization server (`issuerUrl: https://<org>.okta.com`), or with a claim tied to the `groups` scope, add `groups` to `auth.oidc.scopes`.
- Use a narrow claim filter, such as **Starts with** `kubeast-`. A token can carry up to 100 groups. Above that limit, Okta refuses sign-in and Kubeast reports `oidc_denied`.

## 5. Kubernetes side

A signed-in person's requests go to the target cluster as **that person's email + the group `kubeast:viewer`/`operator`/`admin`** (impersonation).
Provider groups do not go to the cluster RBAC directly.
A sign-in that reaches a self sign-up (an account the sign-up form made) still waiting for approval removes that account's password and ends its tokens, because the sign-up proved nothing about the address. The account also becomes one the provider made (`auth_source` `oidc`): the password form refuses it and an admin's reset gives it no password, also once it is approved. Self sign-ups taken over so by earlier versions become so at the upgrade (migration 32), a password an admin's reset gave one since included, and their tokens end when they hold a password; the upgrade knows a self sign-up by its `user.register` row, so one whose row the audit retention already removed stays a password account. A self sign-up an earlier version took over during a rolling upgrade or after a rollback becomes so at its next sign-in through the provider, unless an admin approved it and gave it a password before then; one an earlier version made after the upgrade's migration ran (during a rolling upgrade or after a rollback) is not marked as a self sign-up and stays a password account. An account an admin made stays a password account whatever its account level, `Pending` included (an admin's choice, or `defaultRole` on a role sync), and so does a self sign-up an admin approved before the provider reached it while it holds a level past `Pending`, so a person who signs in both ways keeps both.
For the cluster-side bindings, see [cluster-requirements §1](cluster-requirements.md).

## 6. Sign-in failure codes

| `/login?error=` | Meaning | Where to look |
| --- | --- | --- |
| `oidc_provider` | Discovery failed (address, network, TLS) | `issuerUrl`, NetworkPolicy egress, private CA (`customCAs`) |
| `oidc_state` | The state cookie is missing or does not match | `cookieSecure` and the access scheme (Secure cookies are dropped over HTTP), another tab, expiry |
| `oidc_denied` | The provider refused (`error=` response) | User assignment and consent at the provider |
| `oidc_exchange` | The code → token exchange failed | Client secret, redirect URI match |
| `oidc_token` | No ID token, or verification failed (signature, audience, expiry, nonce) | `clientId`, clock, the auth-service log for a provider key under 2048 bits (§1) |
| `oidc_account_conflict` | The provider's name is not an address and matches an account made with a password | Rename the person at the provider, or set `claims.email` to a claim that holds an address. That account keeps its password sign-in |
| `oidc_account_off` | The address is the built-in admin (`admin.email`) and it is turned off (`admin.enabled: false`). No account is made or changed | Sign in as another person, or turn the account on ([Configuration](configuration.md#turning-off-the-built-in-admin)) |
| `oidc_no_email` | No email claim | Scope `email`, `claims.email` |
| `oidc_email_unverified` | `email_verified=false` | Email verification at the provider |
| `oidc_domain` | Outside `allowedDomains` | The value |
| `oidc_email_invalid` | A first sign-in whose name cannot be a Kubernetes user: it holds a colon (`system:`, `eks:`, `kubeast:` and the like are kept for the cluster's own users), a space or a control character. An account that already exists is not refused | `claims.email` |
| `oidc_groups_overage` | The ID token names the group claim (`claims.groups`) in `_claim_names` instead of carrying it, as Entra ID does for a person in more than 200 groups, so the person's groups are unknown. No account is made or changed, and a session the person already holds stays until it ends. The server log line and the failure row (`after.claim`) name the claim. With `auth.oidc.entraGroups` on, this is the code when Microsoft Graph did not give the groups (`after.groups_lookup`) | Entra ID: groups assigned to the application, app roles with `claims.groups: roles`, or `auth.oidc.entraGroups` (§4) |
| `oidc_role_missing` | No role holds the exact name `roleMapping` (for the person's group) or `defaultRole` gives: the setting misspells it, or an upgrade renamed the role (0.7.8, [Features](features.md) "Role names"). The server log line and the failure row (`after.role`, `after.setting`) name both | The value, against Admin → Roles. auth-service warns at start of each such name with its setting |
| `oidc_provision` | Creating the account or applying the role failed | DB |
