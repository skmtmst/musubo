/** 試験の保存先にある鍵を、R2と同じ接頭辞・ページ単位で返す。 */
export function listTestR2Objects(keys: Iterable<string> | Map<string, unknown>, options: R2ListOptions = {}): R2Objects {
  const source = keys instanceof Map ? keys.keys() : keys;
  const matching = [...source].filter(key => key.startsWith(options.prefix ?? '') && (!options.cursor || key > options.cursor)).sort();
  const page = matching.slice(0, options.limit ?? 1000);
  const result = {
    objects: page.map(key => ({
      key, version: 'fixture', size: 0, etag: 'fixture', httpEtag: '"fixture"', uploaded: new Date(0),
      storageClass: 'Standard', checksums: {toJSON: () => ({})}, writeHttpMetadata: () => {},
    })),
    delimitedPrefixes: [],
  };
  return matching.length > page.length
    ? {...result, truncated: true, cursor: page.at(-1)!}
    : {...result, truncated: false};
}
