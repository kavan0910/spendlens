import { useEffect, useMemo, useRef, useState } from 'react'
import { applySettings, extractSettings, settingsApi, stable, type Settings } from './settingsSync'
import type { Persisted } from './store'

/**
 * Keeps your rules, custom categories, exchange rates, net deposits and manual category picks identical on every device.
 * On opening: merge with the server (nothing is ever lost from either side, the server wins ties). After that your edits replace the server copy.
 * Returns whether that first merge is done, so nothing is created from a copy that is still out of date.
 */
export function useSettingsSync(state: Persisted, setState: (f: (s: Persisted) => Persisted) => void, enabled: boolean) {
  const [ready, setReady] = useState(false)
  const last = useRef('')
  const remote = useRef<Settings | null>(null)

  useEffect(() => {
    if (!enabled || ready) return
    let dead = false
    settingsApi.merge(extractSettings(state)).then(r => {
      if (dead) return
      remote.current = r.settings
      last.current = stable(r.settings)
      setState(s => applySettings(s, r.settings))
      setReady(true)
    }).catch(() => { /* offline or no server: everything keeps working locally */ })
    return () => { dead = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ready])

  const current = useMemo(() => stable(extractSettings(state)), [state.rules, state.customCategories, state.fx, state.netDeposits, state.currency, state.txns, state.removedManual, state.bills, state.billsGone, state.goals, state.splits, state.splitsGone]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!ready || current === last.current) return
    const t = setTimeout(() => {
      const mine = JSON.parse(current) as Settings
      settingsApi.replace(mine).then(r => {
        remote.current = r.settings; last.current = stable(r.settings)
        // the server may have added what another device saved meanwhile; take it in, unless you have edited again since (that edit is sent next)
        if (currentRef.current === current) setState(s => applySettings(s, r.settings))
      }).catch(() => { /* will retry on the next change */ })
    }, 800)
    return () => clearTimeout(t)
  }, [current, ready])

  // coming back to the app picks up what changed on your other devices (only when nothing here is still waiting to be sent)
  const currentRef = useRef(current)
  currentRef.current = current
  useEffect(() => {
    if (!ready) return
    const pull = () => {
      if (document.hidden || currentRef.current !== last.current) return
      settingsApi.get().then(r => {
        if (!r.settings || currentRef.current !== last.current) return
        remote.current = r.settings
        last.current = stable(r.settings)
        setState(s => applySettings(s, r.settings!))
      }).catch(() => { /* offline: try again next time */ })
    }
    addEventListener('focus', pull); document.addEventListener('visibilitychange', pull)
    return () => { removeEventListener('focus', pull); document.removeEventListener('visibilitychange', pull) }
  }, [ready]) // eslint-disable-line react-hooks/exhaustive-deps

  // transactions that arrive later from a bank sync get the category you picked by hand on any device
  useEffect(() => {
    if (!ready || !remote.current) return
    const ov = remote.current.overrides
    if (!Object.keys(ov).length) return
    setState(s => (s.txns.some(t => ov[t.id] && !t.manual) ? applySettings(s, remote.current!) : s))
  }, [state.txns, ready]) // eslint-disable-line react-hooks/exhaustive-deps
  return ready
}
