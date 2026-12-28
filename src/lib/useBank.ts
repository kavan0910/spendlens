import { useCallback, useEffect, useRef, useState } from 'react'
import { bank, invest, LINK_TOKEN_KEY, loadPlaidLink, type AutoReconnect, type BankItem, type BankStatus, type ServerTxn } from './bank'
import type { SwPayload } from './splitwise'

const POLL_MS = 5 * 60 * 1000

/** Keeps connected accounts in sync: on load, on window focus (if stale), every 5 minutes, and on demand. */
export function useBank(onData: (txns: ServerTxn[], items: BankItem[], splitwise: SwPayload | null) => void) {
  const [status, setStatus] = useState<BankStatus | null>(null)   // null = API not available (e.g. static hosting)
  const [syncing, setSyncing] = useState(false)
  const [error, setError] = useState('')
  const [linkVersion, setLinkVersion] = useState(0)   // bumps after a successful Link: investments views reload
  const busy = useRef(false)
  const last = useRef(0)
  const cb = useRef(onData); cb.current = onData
  const followUps = useRef<ReturnType<typeof setTimeout>[]>([])
  const [checking, setChecking] = useState(false)
  const again = useRef<() => void>(() => {})   // the follow-up checks call refresh again through this   // a manual sync asked the banks for fresh data and we are waiting for it

  /** manual = the user pressed Sync: also ask the banks to fetch now, then look again as the new rows arrive. */
  const refresh = useCallback(async (sync = true, manual = false, itemId?: string) => {
    if (busy.current) return
    busy.current = true; setSyncing(true)
    try {
      let st = await bank.status()
      if (sync && (st.items.length || st.splitwise?.connected)) {
        const r = await bank.sync(itemId, manual)
        if (r.refreshing) {
          // Plaid fetches from the bank in the background; the new transactions usually land within a minute
          followUps.current.forEach(clearTimeout)
          setChecking(true)
          followUps.current = [15e3, 40e3, 90e3].map((ms, k, all) => setTimeout(() => { again.current(); if (k === all.length - 1) setChecking(false) }, ms))
        }
      }
      const data = await bank.transactions()
      st = { ...st, items: data.items, splitwise: data.splitwise ? { ...data.splitwise, records: undefined } as BankStatus['splitwise'] : st.splitwise }
      setStatus(st); setError(''); last.current = Date.now()
      cb.current(data.txns, data.items, data.splitwise ?? null)
    } catch (e) {
      const err = e as Error & { status?: number }
      if (err.status === 404 || /unavailable/i.test(err.message)) setStatus(null)
      else setError(err.message)
    } finally { busy.current = false; setSyncing(false) }
  }, [])

  useEffect(() => { again.current = () => { refresh(true) } }, [refresh])

  useEffect(() => {
    refresh(true)
    const t = setInterval(() => refresh(true), POLL_MS)
    const onFocus = () => { if (Date.now() - last.current > 2 * 60 * 1000) refresh(true) }
    window.addEventListener('focus', onFocus)
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus); followUps.current.forEach(clearTimeout) }
  }, [refresh])

  /** Opens Plaid Link. With itemId it re-authenticates that connection instead of adding a new one. */
  const openLink = useCallback(async (itemId?: string, receivedRedirectUri?: string, opts: { investments?: boolean } = {}) => {
    setError('')
    try {
      const token = receivedRedirectUri ? localStorage.getItem(LINK_TOKEN_KEY) : (await bank.linkToken(itemId, opts.investments)).link_token
      if (!token) throw new Error('The bank sign-in session expired. Please try connecting again.')
      if (!receivedRedirectUri) localStorage.setItem(LINK_TOKEN_KEY, token)   // needed to resume after an OAuth redirect
      const Plaid = await loadPlaidLink()
      const handler = Plaid.create({
        token,
        ...(receivedRedirectUri ? { receivedRedirectUri } : {}),
        onSuccess: async (publicToken: string, meta: { institution?: { name?: string; institution_id?: string } }) => {
          try {
            if (itemId) await bank.sync(itemId)
            else await bank.exchange(publicToken, meta?.institution)
            if (opts.investments) await invest.refresh(itemId)      // pull holdings straight away now that access is granted
            localStorage.removeItem(LINK_TOKEN_KEY)
            await refresh(false)
            setLinkVersion(v => v + 1)
          } catch (e) { setError((e as Error).message) }
        },
        onExit: (err: { display_message?: string; error_message?: string } | null) => { if (err) setError(err.display_message || err.error_message || 'Connection cancelled.') },
      })
      handler.open()
    } catch (e) { setError((e as Error).message) }
  }, [refresh])

  // a connection that is still loading its first batch of transactions: check again every few seconds
  const loading = !!status?.items.some(i => i.status === 'pending' || i.status === 'new')
  useEffect(() => {
    if (!loading) return
    let n = 0
    const t = setInterval(() => { if (++n > 12) clearInterval(t); else refresh(true) }, 5000)
    return () => clearInterval(t)
  }, [loading, refresh])

  // coming back from a bank's OAuth page: reopen Link with the saved token
  useEffect(() => {
    if (new URLSearchParams(location.search).has('oauth_state_id')) {
      const href = location.href
      history.replaceState(null, '', location.pathname)
      openLink(undefined, href)
    }
  }, [openLink])

  // a "sign in again" email links to #signin=<connection>: once unlocked and loaded, point the Accounts panel at that connection.
  // It does not open the bank's sign-in by itself: iPhones need a tap for that, and the panel shows any error.
  const [signinId, setSigninId] = useState<string | null>(null)
  const items = status?.items
  useEffect(() => {
    const take = () => {
      const m = /^#signin=([^&]+)/.exec(location.hash)
      if (!m || !items) return
      const id = decodeURIComponent(m[1])
      history.replaceState(null, '', location.pathname + location.search)
      if (items.some(i => i.id === id && i.provider !== 'demo')) setSigninId(id)
    }
    take()
    addEventListener('hashchange', take)          // the link can land in a tab that is already open
    return () => removeEventListener('hashchange', take)
  }, [items])

  // Amex: the Mac can sign in by itself. Tapping Reconnect starts it there; this follows along until it is done.
  const [auto, setAuto] = useState<AutoReconnect | null>(null)
  useEffect(() => { if (status) setAuto(a => a?.state === 'running' ? a : status.autoReconnect ?? null) }, [status])
  const autoRunning = auto?.state === 'running'
  useEffect(() => {
    if (!autoRunning) return
    const t = setInterval(async () => {
      try {
        const { autoReconnect: a } = await bank.reconnectState()
        if (a?.state === 'running') return
        clearInterval(t)
        setAuto(a)
        if (a?.state === 'signed-in' || a?.state === 'not-needed') {
          await bank.sync(a.itemId)
          await refresh(false)
        }
      } catch { /* phone offline for a moment: ask again */ }
    }, 2500)
    return () => clearInterval(t)
  }, [autoRunning, refresh])
  const reconnect = useCallback(async (itemId: string) => {
    if (auto?.itemId !== itemId) return openLink(itemId)
    setSigninId(itemId)                      // shows the Accounts panel, where the progress is
    setError('')
    try { setAuto((await bank.reconnect(itemId)).autoReconnect) } catch (e) { setError((e as Error).message) }
  }, [auto?.itemId, openLink])

  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setError(''); setSyncing(true)
    try { await fn(); busy.current = false; await refresh(false) } catch (e) { setError((e as Error).message); setSyncing(false) }
  }, [refresh])

  return {
    available: status !== null, status, items: status?.items ?? [], syncing, error, linkVersion, clearError: () => setError(''),
    checking,
    refresh: () => refresh(true, true),
    openLink, reconnect, auto,
    signinId, clearSignin: () => setSigninId(null),
    addDemo: (key: string) => run(() => bank.demo(key)),
    syncOne: (id: string) => refresh(true, true, id),
    disconnect: (id: string) => run(() => bank.remove(id)),
    splitwise: status?.splitwise ?? { connected: false },
    connectSplitwise: (key: string) => run(() => bank.splitwiseConnect(key)),
    syncSplitwise: (full = false) => run(() => bank.splitwiseSync(full)),
    disconnectSplitwise: () => run(() => bank.splitwiseRemove()),
  }
}
export type BankHook = ReturnType<typeof useBank>
