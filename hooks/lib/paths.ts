// Where the log goes when the engine does not name the plugin's data folder.

/**
 * The data folder the engine gives a plugin installed from a marketplace,
 * `<config>/plugins/data/<plugin>-<marketplace>`, worked out from the folder it
 * is installed in, `<config>/plugins/cache/<marketplace>/<plugin>/<version>`.
 * Empty for a plugin loaded from anywhere else: no log then.
 */
export function dataDirFor(root: string): string {
  const m = /^(.*)\/plugins\/cache\/([^/]+)\/([^/]+)\/[^/]+\/?$/.exec(root)
  return m ? `${m[1]}/plugins/data/${m[3]}-${m[2]}` : ''
}
