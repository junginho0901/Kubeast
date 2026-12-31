import { failureText } from './failureText'

type Tr = (key: string, fallback: string, opts?: Record<string, unknown>) => string

// The rule auth-service refused a password by, beside its English sentence: sign-up and one's own change answer it
// next to `detail`, an admin's form and file next to `reason_detail` and a left-out account's `detail`.
export interface PasswordRule {
  code?: string
  values?: Record<string, string | number>
}

// A password the rules refused, in the reader's language. Any other refusal, and a rule this screen does not know,
// keeps the server's English.
export function passwordRuleText(rule: PasswordRule | null | undefined, english: string, tr: Tr): string {
  if (!rule?.code?.startsWith('password_')) return english
  return tr(`account.passwordRule.${rule.code}`, english, { ...(rule.values ?? {}) })
}

// failureText of one's own password change: the rule's words when the rules refused the password.
export function passwordFailureText(err: unknown, tr: Tr): string {
  const data = (err as { response?: { data?: PasswordRule } } | null | undefined)?.response?.data
  // not one of the rules: the current password, a temporary one, given again as the new one
  if (data?.code === 'password_unchanged') return tr('account.password.unchanged', failureText(err))
  return passwordRuleText(data, failureText(err), tr)
}

// The server's reason a sign-up was refused, a password's rule in the reader's language; "" when it gave none.
export function signUpRefusalText(err: unknown, tr: Tr): string {
  const data = (err as { response?: { data?: PasswordRule & { detail?: unknown } } } | null | undefined)?.response?.data
  return typeof data?.detail === 'string' && data.detail ? passwordRuleText(data, data.detail, tr) : ''
}
