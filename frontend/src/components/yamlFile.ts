// A file given to the create window in place of typing: the checks it passes before its text is put in the editor. It is
// never sent anywhere from here; the person reads the text and presses Create.

/** The largest file taken, under the 4 MiB the gateway lets a body be, with room for the rest of the request. */
export const YAML_FILE_MAX = 1024 * 1024

const EXTENSIONS = ['.yaml', '.yml', '.json']

export type YamlFileProblem = 'kind' | 'tooBig' | 'notText' | 'unreadable'

export type YamlFileRead = { text: string; problem?: undefined } | { text?: undefined; problem: YamlFileProblem }

/** The accept list of the file window; a name is checked again on the file, since a drop does not follow it. */
export const YAML_FILE_ACCEPT = '.yaml,.yml,.json,application/json,text/yaml'

/** Reads the file as text: a name with another ending, a file over the largest, one that is not UTF-8 or holds a NUL is refused. */
export async function readYamlFile(file: Pick<File, 'name' | 'size' | 'arrayBuffer'>): Promise<YamlFileRead> {
  const name = file.name.toLowerCase()
  if (!EXTENSIONS.some((end) => name.endsWith(end))) return { problem: 'kind' }
  if (file.size > YAML_FILE_MAX) return { problem: 'tooBig' }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch {
    // a folder, or a file the browser can no longer read
    return { problem: 'unreadable' }
  }
  // the size is the file's word; the bytes read are what counts
  if (bytes.length > YAML_FILE_MAX) return { problem: 'tooBig' }
  if (bytes.includes(0)) return { problem: 'notText' }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  } catch {
    return { problem: 'notText' }
  }
}
