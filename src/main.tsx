import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { LockGate } from './Lock.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LockGate><App /></LockGate>
  </StrictMode>,
)

// Home Screen app: a small cache for the app shell so it opens even when the Mac is briefly unreachable
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => { /* optional */ }) })
}

// Memorable theme: cursor-follow spotlight on cards
document.addEventListener('pointermove', e => {
  const card = (e.target as HTMLElement).closest?.('.card') as HTMLElement | null
  if (!card) return
  const r = card.getBoundingClientRect()
  card.style.setProperty('--mx', `${e.clientX - r.left}px`)
  card.style.setProperty('--my', `${e.clientY - r.top}px`)
})
