**English** | [한국어](ko/oidc.md)

# SSO (OIDC) setup

Kubeast can sign people in with one OpenID Connect provider (Keycloak, Google, Entra ID, Okta, etc.).
This document covers creating a client at the provider, setting the chart values, choosing the first admin, and connecting groups to roles.
The authoritative description of the values is `auth.oidc` in [`helm/kubeast/values.yaml`](../helm/kubeast/values.yaml).

## 1. How it works

- Authorization code flow with PKCE (S256). The state, nonce and PKCE verifier are kept in a signed cookie.
- The ID token's signature, issuer, audience (`clientId`), expiry and nonce are checked with the keys from discovery (`<issuerUrl>/.well-known/openid-configuration`).
- An RSA key under 2048 bits in the provider's key set is not used (from 0.8.1): auth-service logs it (`OIDC: an RSA key of the provider under 2048 bits is not used …`, with its `kid` and size), and an ID token it signed is refused with `oidc_token`.
- If `email_verified` is `false`, the sign-in is refused. If `allowedDomains` is set, only mail addresses in those domains are accepted.
- The account is created at the first sign-in (no password). If an account with the same email already exists, the person signs in to that account.
- An admin's password reset is refused for an account the provider made (400): a reset gives it no password. The same holds for a self sign-up the provider took over (§5), and not for the chart's `admin` account (below).
- An account the provider made does not sign in with a password, also one an admin's reset gave it in an earlier version: the answer is a wrong password's `Invalid credentials` (401) and the audit row says `single_sign_on_account`. The chart's `admin` account (`admin.email`) signs in with its password whatever made it, so it stays the way in while the provider is down (`auth.passwordLogin: admin-only` included). It is the account stored under that address as written: an account whose address differs from it only in letter case, such as one the provider made from its lowercased claim, is another account.
- A name that is not an address (`claims.email` set to a username claim) does not reach an account made with a password, such as the chart's `admin`: the sign-in is refused with `oidc_account_conflict`. Accounts the provider made, and addresses in any claim, sign in as before.
- If `claims.email` is a claim people can change themselves at the provider, set `allowedDomains`. An address is taken as the provider's word, whichever claim holds it, and that list is what limits which addresses count.
- Both success and failure are recorded in the audit log: `user.login.success`, or `user.login.failed` with a reason code (§6).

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

- When several groups match, the broader one wins: account level Admin > custom > Member > Pending, per cluster Admin > Write > Read.
- With `syncRoles: true` and **a group claim in the token**, roles are synced again at every sign-in. Remove a group at the provider, and the permission goes too at the next sign-in (`defaultRole` when no group maps).
- **Without a group claim** (Google), permissions an admin gave on screen are not overwritten.
- Namespace-scoped permissions are given through custom roles (`namespaces` in `auth.impersonation.customRoles`).
- The waiting-for-approval screen shows one of two messages:
  - On installs that sync roles from groups at every sign-in, it says "Ask an administrator to add you to a group there, then sign out and sign in again."
    These are installs with `syncRoles` and a provider that sends a group claim, or Google with `googleGroups` on (`roles_from_groups` in `GET /api/v1/auth/oidc/config`).
  - Otherwise it says "Once an administrator assigns your role, sign out and sign in again."

## 4. By provider

### Keycloak

- Client: Client authentication on (confidential), Standard flow, Valid redirect URIs = the callback above, (advanced) PKCE method S256.
- Groups: a **Group Membership** mapper in a client-dedicated scope (or a default scope), with these settings:
  - Token Claim Name `groups`
  - **Full group path off**. When it is on, a `/` is prepended, as in `/kubeast-admins`, and the name does not match `roleMapping`.
  - Add to ID token on
- `issuerUrl`: `https://<keycloak>/realms/<realm>`.
- If Keycloak is open only on a port other than 443 (8443, etc.), add a NetworkPolicy rule for that address and port in `auth.oidc.egress`. By default, auth-service goes out only on 443 and 6443.
- Verified (2026-10-21, Keycloak 26.8.1) with e2e `oidc-keycloak.spec.ts` (`e2e/scripts/oidc-keycloak.sh up`), against a realm set up as above: [`deploy/kind/keycloak-realm.json`](../deploy/kind/keycloak-realm.json), with groups `sre`, `dev`, `viewer` and PKCE S256 required.
  - Groups map to the account level and cluster roles.
  - People without a group are Pending.
  - Moving someone to another group in Keycloak changes their cluster role at the next sign-in and records `user.cluster_role.set` (`via: oidc`).
  - Kubeast sign-out ends only the Kubeast session and leaves the Keycloak session. Signing in again in the same browser does not ask for the password.
- Since 2026-11-28 `e2e/scripts/oidc-keycloak.sh` starts Keycloak 26.8.2; not run yet: `oidc-keycloak.spec.ts` with it.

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
- **Groups from Microsoft Graph** (`auth.oidc.entraGroups`): for a sign-in whose ID token names the groups in `_claim_names`, auth-service asks Microsoft Graph for the person's groups with the access token of that sign-in (`POST https://graph.microsoft.com/v1.0/me/getMemberGroups`) and goes on with the groups `roleMapping`, `clusterGroupMapping` and `clusterGroupPrefix` use. A token that carries its groups asks Graph nothing.
  - The access token needs Microsoft Graph's delegated `User.Read`: add it to the scopes (`auth.oidc.scopes: [openid, email, profile, User.Read]`).
  - `securityGroupsOnly: true` (the default) asks for security groups only, as the groups claim's **Security groups** does; `false` asks for every group the person is in.
  - `graphUrl` is Microsoft Graph's address, another one for a national cloud. auth-service follows no redirect from it, so the token goes there only.
  - When Graph does not give the groups (an error, or no answer within 5 seconds), the sign-in is refused with `oidc_groups_overage`, as with the read off. The login rows say how the read went in `after.groups_lookup` (`microsoft graph ok: <read>, <mapped>`, or `failed:` and the reason).
- An account without a mailbox has no `email` claim, so its sign-in is refused with `oidc_no_email`. To sign such accounts in, set `auth.oidc.claims.email: preferred_username` (the user principal name, `name@<tenant domain>`) and list your tenant's domains in `allowedDomains`. The claim is then read for every sign-in, so a person whose mail address and user principal name differ signs in to another account than before. Microsoft says this claim can change: a person renamed in Entra ID becomes a new account in Kubeast.

### Okta

- OIDC Web Application, Sign-in redirect URI = the callback above. `issuerUrl` is the authorization server you use (`https://<org>.okta.com/oauth2/default`, etc.).
- For groups, add a groups claim on the authorization server, include it in the **ID Token** and set it to **Always**. Without **Always** the claim goes only into tokens that ask for it, and people sign in with no groups (`defaultRole`).
- With the org authorization server (`issuerUrl: https://<org>.okta.com`), or with a claim tied to the `groups` scope, add `groups` to `auth.oidc.scopes`.
- Keep the claim's filter narrow, such as **Starts with** `kubeast-`. A token holds up to 100 groups; past that, Okta refuses the sign-in and it comes back with `oidc_denied`.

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
| `oidc_no_email` | No email claim | Scope `email`, `claims.email` |
| `oidc_email_unverified` | `email_verified=false` | Email verification at the provider |
| `oidc_domain` | Outside `allowedDomains` | The value |
| `oidc_email_invalid` | A first sign-in whose name cannot be a Kubernetes user: it holds a colon (`system:`, `eks:`, `kubeast:` and the like are kept for the cluster's own users), a space or a control character. An account that already exists is not refused | `claims.email` |
| `oidc_groups_overage` | The ID token names the group claim (`claims.groups`) in `_claim_names` instead of carrying it, as Entra ID does for a person in more than 200 groups, so the person's groups are unknown. No account is made or changed, and a session the person already holds stays until it ends. The server log line and the failure row (`after.claim`) name the claim. With `auth.oidc.entraGroups` on, this is the code when Microsoft Graph did not give the groups (`after.groups_lookup`) | Entra ID: groups assigned to the application, app roles with `claims.groups: roles`, or `auth.oidc.entraGroups` (§4) |
| `oidc_role_missing` | No role holds the exact name `roleMapping` (for the person's group) or `defaultRole` gives: the setting misspells it, or an upgrade renamed the role (0.7.8, [Features](features.md) "Role names"). The server log line and the failure row (`after.role`, `after.setting`) name both | The value, against Admin → Roles. auth-service warns at start of each such name with its setting |
| `oidc_provision` | Creating the account or applying the role failed | DB |
