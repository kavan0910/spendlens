import type { Msg } from './llm'

export interface Chat { id: string; title: string; updatedAt: number; msgs: Msg[] }
const KEY = 'spendlens:chats:v1'
const MAX_CHATS = 50

export function loadChats(): Chat[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    if (!Array.isArray(raw)) return []
    return raw
      .filter((c: any) => c && typeof c.id === 'string' && Array.isArray(c.msgs))
      .map((c: any): Chat => ({
        id: c.id,
        title: String(c.title ?? 'Chat'),
        updatedAt: Number(c.updatedAt) || 0,
        msgs: c.msgs.filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && (m.content || (Array.isArray(m.actions) && m.actions.length))),
      }))
      .filter(c => c.msgs.length)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  } catch { return [] }
}

export function saveChats(chats: Chat[]) {
  try { localStorage.setItem(KEY, JSON.stringify(chats.slice(0, MAX_CHATS))) } catch { /* storage full / blocked */ }
}

export const newChatId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`)
export const titleOf = (text: string) => { const t = text.trim().replace(/\s+/g, ' '); return t.length > 56 ? t.slice(0, 55) + '…' : t }

export function whenLabel(ts: number) {
  const d = new Date(ts), now = new Date()
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return `Today, ${time}`
  const y = new Date(now); y.setDate(now.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return `Yesterday, ${time}`
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}
