// Which session started which, in the desktop app. Recorded only for now: no
// figure, view or decision reads it yet.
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
