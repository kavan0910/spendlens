import { beforeEach, describe, expect, it } from 'vitest'
import { loadChats, saveChats, titleOf, whenLabel } from '../chats'

const store = new Map<string, string>()
beforeEach(() => {
  store.clear()
  ;(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
})

describe('chat history', () => {
  it('round-trips conversations, newest first', () => {
    saveChats([
      { id: 'a', title: 'old', updatedAt: 1, msgs: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }] },
      { id: 'b', title: 'new', updatedAt: 5, msgs: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }] },
    ])
    expect(loadChats().map(c => c.id)).toEqual(['b', 'a'])
  })
  it('drops empty messages, empty chats and corrupt data', () => {
    saveChats([{ id: 'x', title: 't', updatedAt: 1, msgs: [{ role: 'user', content: 'q' }, { role: 'assistant', content: '' }] }, { id: 'y', title: 'e', updatedAt: 2, msgs: [] }])
    const c = loadChats()
    expect(c).toHaveLength(1)
    expect(c[0].msgs).toHaveLength(1)
    store.set('spendlens:chats:v1', '{not json')
    expect(loadChats()).toEqual([])
  })
  it('titles and labels', () => {
    expect(titleOf('  Where   can I cut spending?  ')).toBe('Where can I cut spending?')
    expect(titleOf('x'.repeat(100))).toHaveLength(56)
    expect(whenLabel(Date.now())).toMatch(/^Today/)
  })
})
