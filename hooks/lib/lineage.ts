// Which session started which, in the desktop app. `/budget status` shows a
// session with the ones under it, and the band above the prompt does; no
// figure or decision reads it.
//
// A session's own id is the app's `local_…` id, from CLAUDE_CODE_HOST_SESSION_ID
// (desktop only; the terminal and `claude -p` have none). The id of the session
// that started it is in no API: the app writes it into the side session's first
// message, as the last line, naming the group's notes folder after the session
// that started it:
//
//   Shared notes folder for this group of sessions (…): …/side-session-notes/local_<id>
//
// That is the app's wording, not a contract: if it changes, no parent is found.

/** An id of the desktop app's sessions, or null. */
export function asHostId(value: unknown): string | null {
  return typeof value === 'string' && /^local_[0-9A-Za-z-]{1,64}$/.test(value) ? value : null
}

const NOTES_LINE = /^Shared notes folder for this group of sessions\b[^\n]*?side-session-notes\/(local_[0-9A-Za-z-]{1,64})\s*$/gm

/**
 * The session that started this one, from its first message, or null. The
 * brief may name other notes folders in its own words: only the app's line
 * counts, the last one.
 */
export function parentFrom(text: string): string | null {
  let found: string | null = null
  for (const m of text.matchAll(NOTES_LINE)) found = m[1] ?? found
  return found
}

/**
 * The text of a transcript's first message, from the start of its JSONL: the
 * first `user` line that is not one of the engine's own notes. Null when the
 * part read holds none whole, or when it holds no text.
 */
export function firstMessageFrom(jsonl: string): string | null {
  for (const line of jsonl.split('\n')) {
    if (!line.includes('"user"')) continue
    let entry: unknown
    try {
      entry = JSON.parse(line)
    } catch {
      // the line the read cut, or not one of the transcript's
      continue
    }
    if (!entry || typeof entry !== 'object') continue
    const e = entry as { type?: unknown; isMeta?: unknown; message?: { content?: unknown } }
    if (e.type !== 'user' || e.isMeta === true) continue
    const content = e.message?.content
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return null
    const texts = content.flatMap(part =>
      part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' && typeof (part as { text?: unknown }).text === 'string'
        ? [(part as { text: string }).text]
        : [],
    )
    return texts.length > 0 ? texts.join('\n') : null
  }
  return null
}

/** How the app opens a side session's first message: what the session that started it says it needs to know. */
const BRIEF_START = 'Background (from the session that started this one):'

/**
 * A side session's task, from its first message: the app puts the background
 * first, then a line `Task:` and the task. Null when the message is not one.
 * The label is taken from it, or every side session would read the same.
 */
export function briefTask(text: string): string | null {
  const at = text.indexOf(BRIEF_START)
  if (at < 0) return null
  const m = /^Task:[ \t]*\n?/m.exec(text.slice(at))
  if (!m) return null
  const task = text.slice(at + m.index + m[0].length).trim()
  return task === '' ? null : task
}

/** A label stored before 0.3.0 from a side session's first message: its background, without the app's opening. */
export function withoutBrief(head: string): string {
  return head.startsWith(BRIEF_START) ? head.slice(BRIEF_START.length).trim() : head
}

type Linked = { sid: string; host: string | null; parent: string | null }

/** Walks the links among `pool`: a session's other records come with it, and no record is taken twice. */
function walker<T extends Linked>(pool: readonly T[], order: (a: T, b: T) => number) {
  const out: { rec: T; depth: number }[] = []
  const used = new Set<string>()
  const seen = new Set<string>()
  const add = (r: T, depth: number) => {
    used.add(r.sid)
    out.push({ rec: r, depth })
    if (r.host === null) return
    for (const twin of pool.filter(o => !used.has(o.sid) && o.host === r.host)) {
      used.add(twin.sid)
      out.push({ rec: twin, depth })
    }
  }
  const visit = (host: string | null, depth: number) => {
    if (host === null || seen.has(host)) return
    seen.add(host)
    for (const kid of pool.filter(o => o.parent === host).sort(order)) {
      if (used.has(kid.sid)) continue
      add(kid, depth)
      visit(kid.host, depth + 1)
    }
  }
  return { out, used, add, visit }
}

/**
 * This session and the ones under it, in tree order: each session followed by
 * the ones it started, each set in `order`, and their depth (this session 0).
 * The session's other records (a `/clear` starts a new id) come with it, at its
 * depth. A session whose parent has no record is not reached; a loop in the
 * links stops where it comes back.
 */
export function family<T extends Linked>(self: T, others: readonly T[], order: (a: T, b: T) => number): { rec: T; depth: number }[] {
  const w = walker(others, order)
  w.add(self, 0)
  w.visit(self.host, 1)
  return w.out
}

/**
 * Every session, in tree order: one tree for each session that none of the
 * others started, as `family` draws it. A session whose parent has no record
 * here starts a tree of its own, and so does one outside the desktop app. A
 * session counts as started by another when any of its records says so. The
 * sessions of a loop in the links, which none of them starts, come last, the
 * loop entered at its first in `order`.
 */
export function forest<T extends Linked>(recs: readonly T[], order: (a: T, b: T) => number): { rec: T; depth: number }[][] {
  const w = walker(recs, order)
  const hosts = new Set(recs.map(r => r.host))
  const startedBy = (r: T) => (r.host === null ? r.parent : (recs.find(o => o.host === r.host && o.parent !== null)?.parent ?? null))
  const isRoot = (r: T) => {
    const parent = startedBy(r)
    return parent === null || parent === r.host || !hosts.has(parent)
  }
  const trees: { rec: T; depth: number }[][] = []
  const grow = (root: T) => {
    if (w.used.has(root.sid)) return
    const from = w.out.length
    w.add(root, 0)
    w.visit(root.host, 1)
    trees.push(w.out.slice(from))
  }
  const sorted = [...recs].sort(order)
  for (const r of sorted) if (isRoot(r)) grow(r)
  for (const r of sorted) grow(r)
  return trees
}

/** How much of the transcript's end a session reads for its title at most. */
export const TITLE_TAIL = 256 * 1024

/**
 * The session's title as the desktop app's sidebar shows it, from a piece of
 * its transcript: the last `custom-title` record in it, or null. The app
 * writes that record again every so often, so the transcript's end holds one.
 * The transcript's format is not a contract: if it changes, no title is found
 * and the label stays the folder and the first message.
 */
export function titleFrom(text: string): string | null {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line?.includes('"custom-title"')) continue
    try {
      const r: unknown = JSON.parse(line)
      if (!r || typeof r !== 'object') continue
      const { type, customTitle } = r as { type?: unknown; customTitle?: unknown }
      if (type !== 'custom-title' || typeof customTitle !== 'string') continue
      const title = customTitle.replace(/\s+/g, ' ').trim()
      if (title) return title.slice(0, 200)
    } catch {
      // the piece's first line may start halfway
    }
  }
  return null
}
