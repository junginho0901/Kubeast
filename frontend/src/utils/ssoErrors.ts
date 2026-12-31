// The words for why a single sign-on came back without a session, by the code in ?error= (the sign-in page and /reauth).
// Error codes the OIDC callback sends back as /login?error=<code>. Anything
// else is reported generically; details stay in the server log and audit row.
export const SSO_ERROR_KEYS: Record<string, [string, string]> = {
  oidc_account_off: ['login.errors.ssoAccountOff', 'This account is the built-in admin, which is turned off. Sign in as another person.'],
  oidc_account_conflict: ['login.errors.ssoAccountConflict', 'An account with this name already exists and signs in with its password. Ask an administrator.'],
  oidc_denied: ['login.errors.ssoDenied', 'Sign-in was cancelled or refused by the identity provider.'],
  oidc_domain: ['login.errors.ssoDomain', 'This email domain is not allowed to sign in.'],
  oidc_email_unverified: ['login.errors.ssoEmailUnverified', 'The identity provider has not verified this email address.'],
  oidc_email_invalid: ['login.errors.ssoEmailInvalid', 'This name cannot be used for an account: it may not contain a colon, a space or a control character.'],
  oidc_groups_overage: ['login.errors.ssoGroupsOverage', 'The identity provider did not put your groups in the sign-in token, as it does for a member of very many groups. Ask an administrator: the server log says what to change.'],
  oidc_no_email: ['login.errors.ssoNoEmail', 'The identity provider did not return an email address.'],
  oidc_role_missing: ['login.errors.ssoRoleMissing', 'The role this sign-in gives (auth.oidc.roleMapping or auth.oidc.defaultRole) does not exist. Ask an administrator: the server log names the role.'],
  token_too_large: ['login.errors.tokenTooLarge', 'Your roles differ across too many clusters to fit in a sign-in token. Ask an administrator to align them.'],
  reauth_other_account: ['identityConfirm.reauthErrors.otherAccount', 'The identity provider signed in another account. Your session is unchanged.'],
  reauth_not_recent: ['identityConfirm.reauthErrors.notRecent', 'The identity provider did not ask you again. Sign out at the provider, then try again.'],
  reauth_not_stored: ['identityConfirm.reauthErrors.notStored', 'The earlier sign-in could not be ended, so you are still signed in as before. Try again.'],
}
