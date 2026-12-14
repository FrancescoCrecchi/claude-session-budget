// The sessions the desktop app has archived or deleted, from its own files.
// Its data folder, where the app keeps it (`sessionsDirs`), holds a folder of
// sessions per account and organisation,
// and in each two marks: `archived-sessions.idx`, the list of the archived
// sessions' ids, and a small `deleted_<uuid>` file for each deleted one. The
// mod reads every folder there, so it never needs to know which one is its own,
// and it keeps or logs no folder's name. Nothing else in those folders is read.
// It is not a documented format: whatever this version cannot read counts as
// nothing archived or deleted, and every session shows.

import { asHostId } from './lineage'

export type Gone = 'archived' | 'deleted'

/**
 * Where the desktop app keeps its folders of sessions: in its data folder,
 * `Claude` under the system's folder for application data, on macOS
 * `~/Library/Application Support` and on Windows `%APPDATA%`. Claude Code
 * names no such folder to a mod, so this is where the app puts it by default;
 * an app kept elsewhere (a second instance, say) is not found.
 */
export function sessionsDirs(home: string | undefined, appData: string | undefined): string[] {
  const dirs: string[] = []
  if (appData) dirs.push(`${appData.replace(/[\\/]+$/, '')}\\Claude\\claude-code-sessions`)
  if (home) dirs.push(`${home.replace(/\/+$/, '')}/Library/Application Support/Claude/claude-code-sessions`)
  return dirs
}

/**
 * The ids an `archived-sessions.idx` lists, or null when it is not one this
 * version reads. Text that is not JSON throws: it may be the index caught half
 * written, and the caller keeps what it read before.
 */
export function archivedFrom(text: string): string[] | null {
  const parsed: unknown = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object') return null
  const idx = parsed as { v?: unknown; archived?: unknown }
  if (idx.v !== 1 || !Array.isArray(idx.archived)) return null
  return idx.archived.map(asHostId).filter((id): id is string => id !== null)
}

/** The app id a deletion mark stands for: `deleted_<uuid>` for `local_<uuid>`; null for any other name. */
export function deletedFrom(name: string): string | null {
  return name.startsWith('deleted_') ? asHostId(`local_${name.slice('deleted_'.length)}`) : null
}

/** The marks of one folder of sessions, from its entries' names and its index's text (null without one); throws as `archivedFrom`. */
export function goneIn(names: readonly string[], idx: string | null): Map<string, Gone> {
  const out = new Map<string, Gone>()
  for (const id of (idx === null ? null : archivedFrom(idx)) ?? []) out.set(id, 'archived')
  // a session both archived and deleted is deleted
  for (const name of names) {
    const id = deletedFrom(name)
    if (id) out.set(id, 'deleted')
  }
  return out
}

/** The name of the index in a folder of sessions. */
export const ARCHIVED_IDX = 'archived-sessions.idx'

/** The name of the app's record of a session, in its folder of sessions. */
export const recordName = (host: string) => `${host}.json`

/**
 * The session that started this one, from the app's record of it
 * (`local_<uuid>.json`): its `spawnedFrom.sessionId`, the one field read; null
 * for a session nothing started. Undefined for text that is not JSON, perhaps
 * caught half written, to read again later.
 */
export function spawnedFrom(text: string): string | null | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object') return null
  const from = (parsed as { spawnedFrom?: unknown }).spawnedFrom
  if (!from || typeof from !== 'object') return null
  return asHostId((from as { sessionId?: unknown }).sessionId)
}
