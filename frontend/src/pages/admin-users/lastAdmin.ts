// What a refused account change says: the server's refusal of the last admin in the screen's words, else its own.
export function userActionRefusal(err: any, t: (key: string, fallback: string) => string, fallback: string): string {
  if (err?.response?.data?.code === 'last_admin') {
    return t('adminUsers.lastAdmin', 'The built-in admin account is off and this would leave no admin with every permission who can sign in. Give another account the Admin role first.')
  }
  return err?.response?.data?.detail || err?.response?.data?.error || err?.message || fallback
}

// A reset refused for the last admin says what to do instead, which differs for one's own.
export function resetRefusal(err: any, t: (key: string, fallback: string) => string, self: boolean, fallback: string): string {
  if (err?.response?.data?.code !== 'last_admin') return userActionRefusal(err, t, fallback)
  return self
    ? t('adminUsers.lastAdminOwnReset', 'The built-in admin account is off and resetting your own password would leave no admin who can sign in. Change it on the Account page instead.')
    : t('adminUsers.lastAdminReset', 'The built-in admin account is off and this reset would leave no admin who can sign in. Have the remaining admin change their password first, or make one more admin.')
}
