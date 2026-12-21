import { useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowUp, ClockCounterClockwise as History, Key as KeyRound, ChatText as MessageSquare, Sparkle as Sparkles, PencilSimpleLine as SquarePen, Square, Trash as Trash2, X } from '@phosphor-icons/react'
import ActionCard from './ActionCard'
import { applyAction, previewAction, undoAction, type ActionItem, type Data } from './lib/actions'
import { money } from './lib/store'
import { buildContext, streamChat, type Msg } from './lib/llm'
import { loadChats, newChatId, saveChats, titleOf, whenLabel, type Chat } from './lib/chats'
import type { Txn } from './lib/types'
import { maskText, usePrivacy } from './lib/privacy'

const SUGGESTIONS = [
  'Where can I cut spending the most?',
  'Any unusual or duplicate charges?',
  'Summarise my last month in 3 bullets',
  'Which subscriptions should I review?',
]

export default function Assistant({ open, onClose, txns, data, onData, currency, apiKey, setApiKey }: {
  open: boolean; onClose: () => void; txns: Txn[]; data: Data; onData: (d: Data) => void; currency: string; apiKey: string; setApiKey: (k: string) => void
}) {
  const [chats, setChats] = useState<Chat[]>(loadChats)
  const [activeId, setActiveId] = useState<string | null>(() => loadChats()[0]?.id ?? null) // reopen the latest conversation
  const [showHistory, setShowHistory] = useState(false)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [keyDraft, setKeyDraft] = useState('')
  const abort = useRef<AbortController | null>(null)
  const end = useRef<HTMLDivElement>(null)
  const context = useMemo(() => buildContext(txns, currency), [txns, currency, data.customCategories])
  usePrivacy()
  const fmt = money(currency).full

  const active = chats.find(c => c.id === activeId) ?? null
  const msgs = active?.msgs ?? []

  useEffect(() => { saveChats(chats.filter(c => c.msgs.some(m => m.content))) }, [chats])
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }) }, [msgs, activeId])

  const setMsgsFor = (id: string, m: Msg[]) => setChats(cs => cs.map(c => c.id === id ? { ...c, msgs: m, updatedAt: Date.now() } : c))

  const setAction = (chatId: string, mi: number, aid: string, patch: Partial<ActionItem>) =>
    setChats(cs => cs.map(c => c.id !== chatId ? c : { ...c, msgs: c.msgs.map((m, i) => i !== mi ? m : { ...m, actions: m.actions?.map(a => a.id === aid ? { ...a, ...patch } : a) }) }))
  const applyItem = (chatId: string, mi: number, a: ActionItem) => {
    const r = applyAction(a.call, data)
    if (!r.ok) { setErr(r.error); return }
    onData(r.data)
    setAction(chatId, mi, a.id, { status: 'applied', summary: r.summary, undo: r.undo })
  }
  const undoItem = (chatId: string, mi: number, a: ActionItem) => {
    if (!a.undo) return
    onData(undoAction(a.undo, data))
    setAction(chatId, mi, a.id, { status: 'undone' })
  }

  const stop = () => abort.current?.abort()
  const newChat = () => { stop(); setActiveId(null); setShowHistory(false); setErr(''); setInput('') }
  const openChat = (id: string) => { stop(); setActiveId(id); setShowHistory(false); setErr('') }
  const removeChat = (id: string) => {
    if (id === activeId) { stop(); setActiveId(null) }
    setChats(cs => cs.filter(c => c.id !== id))
  }

  const send = async (text: string) => {
    if (!text.trim() || busy) return
    const user: Msg = { role: 'user', content: text.trim() }
    const next: Msg[] = [...msgs, user]
    let id = activeId
    if (!id || !active) {
      id = newChatId()
      setChats(cs => [{ id: id!, title: titleOf(text), updatedAt: Date.now(), msgs: [...next, { role: 'assistant', content: '' }] }, ...cs])
      setActiveId(id)
    } else setMsgsFor(id, [...next, { role: 'assistant', content: '' }])
    setInput(''); setErr(''); setBusy(true)
    const ctl = abort.current = new AbortController()
    try {
      let acc = ''
      const acts: ActionItem[] = []
      for await (const ev of streamChat(apiKey, context, next, ctl.signal)) {
        if ('text' in ev) acc += ev.text
        else acts.push({ id: newChatId(), call: ev.call, title: previewAction(ev.call, data).title, status: 'pending' })
        setMsgsFor(id, [...next, { role: 'assistant', content: acc, ...(acts.length ? { actions: [...acts] } : {}) }])
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setErr((e as Error).message)
    } finally {
      setBusy(false)
      // drop an empty assistant bubble (error / stopped before any text)
      setChats(cs => cs.map(c => c.id === id ? { ...c, msgs: c.msgs.filter(m => m.content || m.actions?.length) } : c))
    }
  }

  if (!open) return null
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label="AI analyst">
        <header>
          <div className="spark"><Sparkles size={16} /></div>
          <div className="grow">
            <b>{showHistory ? 'History' : 'Ask SpendLens'}</b>
            <div className="muted small">{showHistory ? `${chats.length} saved conversation${chats.length === 1 ? '' : 's'}` : `Gemini · ${txns.length} transactions`}</div>
          </div>
          {apiKey && <>
            <button className={`icon ${showHistory ? 'on' : ''}`} title="Chat history" aria-label="Chat history" onClick={() => setShowHistory(v => !v)}><History size={17} /></button>
            <button className="icon" title="New chat" aria-label="New chat" onClick={newChat}><SquarePen size={16} /></button>
            <button className="icon" title="Remove API key" aria-label="Remove API key" onClick={() => setApiKey('')}><KeyRound size={16} /></button>
          </>}
          <button className="icon" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </header>

        {!apiKey ? (
          <div className="keybox">
            <h2>Connect Gemini</h2>
            <p>Paste a Gemini API key to chat with your transactions. It's stored only in this browser and sent directly to Google. Your transactions are sent to Google's API with each question.</p>
            <input type="password" placeholder="AIza… / AQ.…" value={keyDraft} onChange={e => setKeyDraft(e.target.value)} onKeyDown={e => e.key === 'Enter' && keyDraft.trim() && setApiKey(keyDraft.trim())} />
            <button className="btn primary" disabled={!keyDraft.trim()} onClick={() => setApiKey(keyDraft.trim())}>Save key</button>
          </div>
        ) : showHistory ? (
          <div className="hist">
            <button className="btn primary newbtn" onClick={newChat}><SquarePen size={14} /> New chat</button>
            {!chats.length && <div className="muted hist-empty">No saved conversations yet. Your chats are saved on this device so you can come back to them.</div>}
            {chats.map(c => (
              <div key={c.id} className={`hist-item ${c.id === activeId ? 'on' : ''}`}>
                <button className="hist-open" onClick={() => openChat(c.id)}>
                  <MessageSquare size={15} />
                  <span className="grow"><span className="hist-title">{c.title}</span>
                    <span className="hist-meta">{whenLabel(c.updatedAt)} · {Math.ceil(c.msgs.length / 2)} {c.msgs.length <= 2 ? 'exchange' : 'exchanges'}</span></span>
                </button>
                <button className="icon" title="Delete conversation" aria-label="Delete conversation" onClick={() => removeChat(c.id)}><Trash2 size={15} /></button>
              </div>
            ))}
            {chats.length > 1 && <button className="btn clear-all" onClick={() => { if (confirm('Delete all saved conversations?')) { stop(); setChats([]); setActiveId(null) } }}>Clear all history</button>}
          </div>
        ) : (
          <>
            <div className="chat">
              {!msgs.length && (
                <div className="empty">
                  <h2>What would you like to know?</h2>
                  <div className="chips">{SUGGESTIONS.map(s => <button key={s} className="chip" onClick={() => send(s)}>{s}</button>)}</div>
                  <p className="empty-hint">You can also ask me to change things, like <em>“mark all Remitly transfers as money sent to parents”</em>, add or rename categories. I'll show you what will change before anything is applied.</p>
                </div>
              )}
              {msgs.map((m, i) => (
                m.role === 'user'
                  ? <div key={i} className="msg user">{m.content}</div>
                  : <div key={i} className="msg assistant md">
                      {m.content
                        ? <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: p => <a {...p} target="_blank" rel="noreferrer" />, table: p => <div className="md-table"><table {...p} /></div> }}>{maskText(m.content)}</ReactMarkdown>
                        : m.actions?.length ? <p className="act-hint">Here's what I'd change. Review it, then tap Apply.</p>
                        : (busy && i === msgs.length - 1 ? <span className="typing"><i /><i /><i /><em>Analysing your transactions…</em></span> : null)}
                                          {m.actions?.map(a => (
                        <ActionCard key={a.id} item={a} data={data} fmt={fmt}
                          onApply={() => applyItem(active!.id, i, a)}
                          onDismiss={() => setAction(active!.id, i, a.id, { status: 'dismissed' })}
                          onUndo={() => undoItem(active!.id, i, a)} />
                      ))}
                    </div>
              ))}
              {err && <div className="msg error">{err}</div>}
              <div ref={end} />
            </div>
            <form className="composer" onSubmit={e => { e.preventDefault(); send(input) }}>
              <textarea rows={1} placeholder="Ask about your spending…" value={input} onChange={e => setInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input) } }} />
              {busy
                ? <button type="button" className="send" onClick={stop} aria-label="Stop"><Square size={14} weight="fill" /></button>
                : <button className="send" disabled={!input.trim()} aria-label="Send"><ArrowUp size={16} /></button>}
            </form>
          </>
        )}
      </aside>
    </>
  )
}
