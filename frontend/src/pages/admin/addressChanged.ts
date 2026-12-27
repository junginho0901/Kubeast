// The server's refusal of new credentials for an address it no longer holds (auth-service answerAddressChanged).
export function addressChanged(e: unknown): boolean {
  const r = (e as { response?: { status?: number; data?: { code?: string } } } | null)?.response
  return r?.status === 409 && r.data?.code === 'store_address_changed'
}
