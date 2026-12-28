// What a refused account change says: the server's refusal of the last admin in the screen's words, else its own.
export function userActionRefusal(err: any, t: (key: string, fallback: string) => string, fallback: string): string {
  if (err?.response?.data?.code === 'last_admin') {
    return t('adminUsers.lastAdmin', 'The built-in admin account is off and this would leave no admin with every permission who can sign in. Give another account the Admin role first.')
  }
  return err?.response?.data?.detail || err?.response?.data?.error || err?.message || fallback
}
