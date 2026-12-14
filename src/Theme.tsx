import { useState } from 'react'
import { Moon, Sun } from '@phosphor-icons/react'

const KEY = 'spendlens:theme'

/** Light / dark switch. The saved choice wins; otherwise the system setting. index.html applies it before first paint. */
export function ThemeToggle() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'))
  const flip = () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    const apply = () => { document.documentElement.dataset.theme = next }
    // cross-fade the whole page between themes where the browser supports view transitions
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown }
    if (doc.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) doc.startViewTransition(apply)
    else apply()
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', next === 'dark' ? '#101211' : '#f4f3ee')
    try { localStorage.setItem(KEY, next) } catch { /* private mode: the choice just lasts for this visit */ }
    setTheme(next)
  }
  return (
    <button className="btn icon-btn theme-toggle noprint" onClick={flip} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`} title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>
      {theme === 'dark' ? <Moon size={16} /> : <Sun size={16} />}<span className="menu-label">Night mode</span><span className={`switch${theme === 'dark' ? ' on' : ''}`} aria-hidden="true"><i /></span>
    </button>
  )
}
