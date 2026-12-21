import { Eye, EyeSlash } from '@phosphor-icons/react'
import { setPrivate, usePrivacy } from './lib/privacy'

/** Hide or show every amount. The figures cross-fade where the browser supports view transitions. */
export function PrivacyToggle() {
  const hidden = usePrivacy()
  const flip = () => {
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown }
    const go = () => setPrivate(!hidden)
    if (doc.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) doc.startViewTransition(go)
    else go()
  }
  const label = hidden ? 'Show amounts' : 'Hide amounts'
  return (
    <button className="btn icon-btn theme-toggle privacy-toggle noprint" onClick={flip} aria-pressed={hidden} aria-label={label} title={`${label} (Shift+H)`}>
      {hidden ? <EyeSlash size={16} /> : <Eye size={16} />}<span className="menu-label">Hide amounts</span><span className={`switch${hidden ? ' on' : ''}`} aria-hidden="true"><i /></span>
    </button>
  )
}
