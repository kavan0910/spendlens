import type { Txn } from './types'
import { CATEGORIES } from './categorize'
import type { ActionItem, ToolCall, ToolName } from './actions'
import { byCategory, isTransfer, monthly, recurring, summarize, topMerchants } from './analytics'

// Tried in order; falls through on 404 / 429 / 5xx before any text has streamed.
// Free-tier keys have a separate small daily quota per model, so having several matters.
export const MODELS = ['gemini-3.1-flash-lite', 'gemini-3-flash-preview', 'gemini-3.5-flash', 'gemini-flash-latest']
export const ENV_KEY: string = import.meta.env.VITE_GEMINI_API_KEY ?? ''
export interface Msg { role: 'user' | 'assistant'; content: string; actions?: ActionItem[] }
export type StreamEvent = { text: string } | { call: ToolCall }

const MAX_TXN_LINES = 1500

/** Compact, token-efficient snapshot of the user's finances for the system prompt. */
export function buildContext(txns: Txn[], currency: string): string {
  const spendTx = txns.filter(t => !isTransfer(t))
  const sum = summarize(spendTx)
  const months = monthly(spendTx).map(m => `${m.month}${m.partial ? ' (partial month)' : ''}: income ${Math.round(m.income)}, spending ${Math.round(m.expenses)}, invested ${Math.round(m.invested)}, saved ${Math.round(m.net)}`)
  const cats = byCategory(spendTx).map(c => `${c.name}: ${Math.round(c.value)}`)
  const merch = topMerchants(spendTx).map(m => `${m.name}: ${Math.round(m.total)} (${m.count}x)`)
  const rec = recurring(spendTx).map(r => `${r.name}: ~${Math.round(r.avg)}/mo over ${r.months} months`)
  const lines = [...txns].sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_TXN_LINES)
    .map(t => `${t.date}|${t.description}|${t.amount}|${t.category}${t.account ? `|${t.account}` : ''}`)
  return [
    `Currency: ${currency}. In the raw transaction list positive = money in, negative = money out.`,
    `Accounting rules used in all summaries: Spending is net of refunds; Investments are counted as saving (not spending); Transfers (own-account moves, card bill payments) are excluded to avoid double counting; Saved = Income − Spending.`,
    `## Totals\nincome ${Math.round(sum.income)}, spending ${Math.round(sum.spend)}, invested ${Math.round(sum.invested)}, saved ${Math.round(sum.saved)} (${Math.round(sum.rate * 100)}% of income)`,
    `## Categories (name — kind)\n${CATEGORIES.map(c => `${c.name} — ${c.kind}`).join('\n')}`,
    `## Monthly\n${months.join('\n')}`,
    `## Expenses by category (all time)\n${cats.join('\n')}`,
    `## Top merchants\n${merch.join('\n')}`,
    `## Recurring payments\n${rec.join('\n') || 'none detected'}`,
    `## Transactions (date|description|amount|category|account when connected)${txns.length > MAX_TXN_LINES ? ` — most recent ${MAX_TXN_LINES} of ${txns.length}` : ''}\n${lines.join('\n')}`,
  ].join('\n\n')
}

const SYSTEM = `You are SpendLens, a sharp, friendly personal-finance analyst. You are given the user's bank transactions and pre-computed totals. Answer questions about their spending, find savings, flag unusual or duplicate charges, and explain trends.

Accuracy rules:
- Ground every claim in the data; use real amounts, merchants and dates. If the data can't answer something, say so.
- Use the totals provided for spending/income/saved. Transactions in the "Transfers" category are excluded from those totals: never add them to spending, but you may mention them separately.
- You are not a licensed financial advisor; keep advice practical.

Actions: you can change the user's data with tools: recategorize_transactions, create_category, rename_category, delete_category. Call a tool whenever the user asks to re-label, group, move, mark, tag, add, rename or remove categories (e.g. "mark all Remitly transfers as money sent to parents").
- The user must approve every action in the UI, so never say it is already done. When you call a tool, your text must be ONE or TWO short plain sentences with no headings, bullets or "Next step" line, and must not repeat the details (the UI card already lists the transactions). Example: "I've set this up: Remitly transfers will count as spending under a new category. Review it below and tap Apply."
- Match on text that really appears in the transaction descriptions (check the list), lower-case, e.g. ["remitly"]. Use direction/date/amount filters only when the user asked for them.
- recategorize_transactions creates the category automatically if it doesn't exist; set create_kind: "expense" (counts as spending), "income", "saving" (counts as saved/invested, not spending) or "transfer" (ignored in all totals). Money sent to other people (family support, remittances, rent, gifts) is real spending: use "expense" for it unless the user says to exclude/ignore it. Use "transfer" only for the user's own money moving between their own accounts or card bill payments, "saving" for investing/saving, "income" for money received.
- If the request is ambiguous (which transactions, which category), ask ONE short clarifying question instead of guessing. Built-in categories cannot be renamed or deleted.

Format for normal answers (clean Markdown; does NOT apply when you call a tool):
- Open with ONE sentence that directly answers the question, with the key figure in **bold**.
- Then 2-4 short sections, each with a "### " heading of 2-5 words and at most 3-4 short bullets. No nested bullets. No horizontal rules ("---").
- When comparing several items by amount, use a compact table instead of bullets.
- End with a final line starting "**Next step:**" giving one specific thing for the user to do.
- Never repeat the same figure in more than one section. Keep the whole answer under about 180 words unless the user asks for detail.
- Format money with the currency symbol and thousands separators; dates like "Mar 28".`

const T = { OBJECT: 'OBJECT', STRING: 'STRING', NUMBER: 'NUMBER', BOOLEAN: 'BOOLEAN', ARRAY: 'ARRAY' } as const
const KIND_DESC = '"expense" counts as spending, "income" counts as income, "saving" counts as saved/invested (not spending), "transfer" is ignored in all totals.'
export const TOOLS = [{
  functionDeclarations: [
    {
      name: 'recategorize_transactions',
      description: 'Move all transactions whose description contains any of the given text into a category. Creates the category if it does not exist. The user approves before it is applied.',
      parameters: {
        type: T.OBJECT,
        properties: {
          match: { type: T.ARRAY, items: { type: T.STRING }, description: 'Lower-case text to look for in the transaction description or merchant. Any one match counts, e.g. ["remitly"].' },
          category: { type: T.STRING, description: 'Target category name (an existing one, or a new one to create).' },
          create_kind: { type: T.STRING, enum: ['expense', 'income', 'saving', 'transfer'], description: `Only used when the category is new. ${KIND_DESC}` },
          exclude: { type: T.ARRAY, items: { type: T.STRING }, description: 'Optional text that must NOT appear in the description.' },
          direction: { type: T.STRING, enum: ['out', 'in'], description: 'Optional: "out" = money leaving the account, "in" = money received.' },
          from_date: { type: T.STRING, description: 'Optional start date YYYY-MM-DD.' },
          to_date: { type: T.STRING, description: 'Optional end date YYYY-MM-DD.' },
          min_amount: { type: T.NUMBER, description: 'Optional minimum absolute amount.' },
          max_amount: { type: T.NUMBER, description: 'Optional maximum absolute amount.' },
          remember: { type: T.BOOLEAN, description: 'Apply the same rule to future uploads (default true).' },
        },
        required: ['match', 'category'],
      },
    },
    {
      name: 'create_category',
      description: 'Add a new, empty custom category.',
      parameters: { type: T.OBJECT, properties: { name: { type: T.STRING }, kind: { type: T.STRING, enum: ['expense', 'income', 'saving', 'transfer'], description: KIND_DESC } }, required: ['name'] },
    },
    {
      name: 'rename_category',
      description: 'Rename a custom category (built-in categories cannot be renamed).',
      parameters: { type: T.OBJECT, properties: { from: { type: T.STRING }, to: { type: T.STRING } }, required: ['from', 'to'] },
    },
    {
      name: 'delete_category',
      description: 'Delete a custom category; its transactions move to another category (default "Other").',
      parameters: { type: T.OBJECT, properties: { name: { type: T.STRING }, move_to: { type: T.STRING, description: 'Optional destination category.' } }, required: ['name'] },
    },
  ],
}]
const TOOL_NAMES = new Set<string>(TOOLS[0].functionDeclarations.map(f => f.name))

/** Chat history as Gemini "contents". Proposed actions are described in text so the model knows what happened to them. */
export function toContents(messages: Msg[]) {
  return messages.map(m => {
    const lines = (m.actions ?? []).map(a => {
      const st = a.status === 'applied' ? 'the user applied it' : a.status === 'dismissed' ? 'the user dismissed it' : a.status === 'undone' ? 'it was applied, then undone' : 'awaiting the user\'s approval'
      return `[Proposed action: ${a.title} — ${st}]`
    })
    const text = [m.content, ...lines].filter(Boolean).join('\n') || '(no text)'
    return { role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text }] }
  })
}

function quotaMessage(detail: string) {
  const retry = detail.match(/retry in (?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i)
  const wait = retry ? [retry[1] && `${retry[1]}h`, retry[2] && `${retry[2]}m`, !retry[1] && !retry[2] && retry[3] && `${Math.ceil(+retry[3])}s`].filter(Boolean).join(' ') : ''
  return /per ?day/i.test(detail)
    ? `Gemini's free plan daily limit has been reached for this API key${wait ? ` (resets in about ${wait})` : ''}. Paste a different key via the key icon above, or enable billing for this key in Google AI Studio.`
    : `Gemini is rate-limiting this key${wait ? `. Try again in ${wait}` : ''}.`
}

/** Does the latest message read as a request to change categories (rather than a question)? */
export const wantsAction = (text: string) =>
  /\b(mark|move|rename|label|tag|set|change|put|treat|classify|reclassify|categori[sz]e|recategori[sz]e|file|count)\b[\s\S]*\b(as|to|into|under|category|categories)\b/i.test(text) ||
  /\b(create|add|make|rename|delete|remove|new)\b[\s\S]*\bcategor/i.test(text)

/**
 * Opens a Gemini request, trying several models and giving readable errors.
 * Thinking is switched off: it made replies take 15-20s and its tokens can eat the whole output budget.
 */
async function openModel(apiKey: string, method: string, base: object, signal?: AbortSignal): Promise<Response> {
  const gen = (base as { generationConfig?: object }).generationConfig
  const bodies = [{ ...base, generationConfig: { ...gen, thinkingConfig: { thinkingBudget: 0 } } }, base]
  const call = (model: string, body: unknown) => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:${method}`, {
    method: 'POST', signal, body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
  })
  const errText = async (r: Response) => { try { return (await r.json())?.error?.message ?? '' } catch { return '' } }

  let res: Response | null = null
  let lastErr = 'Request failed'
  let quotaErr = ''
  for (const model of MODELS) {
    for (const body of bodies) {
      const r = await call(model, body)
      if (r.ok && r.body) { res = r; break }
      const detail = await errText(r)
      if (r.status === 429) quotaErr ||= quotaMessage(detail)
      else if (r.status !== 404) lastErr = detail || `Request failed (${r.status})`      // 404 = retired model: not worth showing
      if (r.status === 401 || r.status === 403 || (r.status === 400 && /api key/i.test(detail))) throw new Error(`Gemini rejected the API key: ${detail || 'check it in the chat settings.'}`)
      if (r.status === 400 && body !== base) continue            // model doesn't accept thinkingConfig: retry plain
      if (r.status === 400) { lastErr = detail || lastErr; break }
      break                                                       // 404 / 429 / 5xx: try the next model
    }
    if (res) break
  }
  if (!res?.body) throw new Error(quotaErr || (/high demand|overloaded|unavailable/i.test(lastErr) ? 'Gemini is overloaded right now. Please try again in a moment.' : lastErr))
  return res
}

/** One-shot text answer (no tools, no history). */
export async function completeText(apiKey: string, system: string, prompt: string, signal?: AbortSignal): Promise<string> {
  const res = await openModel(apiKey, 'generateContent', { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: prompt }] }] }, signal)
  const j: any = await res.json()
  const text = (j.candidates?.[0]?.content?.parts ?? []).filter((p: any) => p.text && !p.thought).map((p: any) => p.text).join('')
  if (!text) throw new Error(`The model returned an empty reply${j.candidates?.[0]?.finishReason ? ` (${j.candidates[0].finishReason})` : ''}. Please try again.`)
  return text
}

export async function* streamChat(apiKey: string, context: string, messages: Msg[], signal?: AbortSignal): AsyncGenerator<StreamEvent> {
  const base = {
    systemInstruction: { parts: [{ text: `${SYSTEM}\n\n<transactions>\n${context}\n</transactions>` }] },
    contents: toContents(messages),
    tools: TOOLS,
    // a clear change request must produce a tool call (the lighter models sometimes write it out as text instead)
    ...(wantsAction(messages[messages.length - 1]?.content ?? '') ? { toolConfig: { functionCallingConfig: { mode: 'ANY' } } } : {}),
  }
  const res = await openModel(apiKey, 'streamGenerateContent?alt=sse', base, signal)
  if (!res.body) throw new Error('Empty response from Gemini.')
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = '', any = false, finish = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    const parts = buf.split('\n')
    buf = parts.pop() ?? ''
    for (const line of parts) {
      if (!line.startsWith('data:')) continue
      let ev: any
      try { ev = JSON.parse(line.slice(5)) } catch { continue }
      if (ev.error) throw new Error(ev.error.message ?? 'Stream error')
      if (ev.promptFeedback?.blockReason) throw new Error(`The request was blocked (${ev.promptFeedback.blockReason}).`)
      const c = ev.candidates?.[0]
      if (c?.finishReason) finish = c.finishReason
      for (const p of c?.content?.parts ?? []) {
        if (p.functionCall && TOOL_NAMES.has(p.functionCall.name)) { any = true; yield { call: { name: p.functionCall.name as ToolName, args: p.functionCall.args ?? {} } } }
        else if (p.text && !p.thought) { any = true; yield { text: p.text as string } }
      }
    }
  }
  if (!any) throw new Error(`The model returned an empty reply${finish ? ` (${finish})` : ''}. Please try again.`)
}

const BILL_PROMPT = `This is a photo or scan of a bill, receipt or invoice. List every purchased line item.
Reply with JSON only: {"merchant": string, "date": "YYYY-MM-DD" or "", "currency": 3-letter code or "", "items": [{"name": string, "qty": number, "price": number, "taxed": boolean}], "tax": number, "tip": number, "discount": number, "total": number, "paid_cash": number, "paid_card": number, "change": number}.
Rules: "price" is the total charged for that line (qty x unit price), as printed. When a line shows a reduced or "new" price under it, use the reduced price. Use the item's readable name (expand obvious abbreviations, keep brand names). Do not list tax, tip, subtotal, discounts or payment lines as items. "taxed" is false only when the bill marks the line as tax free (for example a missing tax letter that other lines have, or "N"/"NT"/"Z"); otherwise true. "tax" is the sum of all sales tax lines (GST, HST, PST, QST, state and local). "tip" includes service charges and gratuity; "discount" is the total of coupons and discounts not already taken off the line prices, as a positive number. "total" is the final amount paid. "paid_cash", "paid_card" and "change" come from the payment lines near the total: money handed over in cash, the sum charged to cards (Visa, MasterCard, Amex, debit, tap), and change given back. A bill can have both cash and card. The card slip printed further down repeats the card amount: count it once. When no currency is printed, work it out from the address. If another receipt is partly in the picture, read only the main one. Use 0 for anything not printed. If this is not a bill, return {"items": []}.`

/** Reads a bill image/PDF with Gemini vision and returns the raw JSON text. */
export async function readBill(apiKey: string, mime: string, base64: string, signal?: AbortSignal): Promise<string> {
  const res = await openModel(apiKey, 'generateContent', {
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: mime, data: base64 } }, { text: BILL_PROMPT }] }],
    generationConfig: { responseMimeType: 'application/json' },
  }, signal)
  const j: any = await res.json()
  const text = (j.candidates?.[0]?.content?.parts ?? []).filter((p: any) => p.text && !p.thought).map((p: any) => p.text).join('')
  if (!text) throw new Error('Could not read this bill. Try a clearer, well-lit photo.')
  return text
}
