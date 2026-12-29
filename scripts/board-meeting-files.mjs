/**
 * How a meeting folder in ctoroundtable-hq is read. Pure, so it can be tested
 * without a database; sync-board-meetings.mjs does the writing.
 */

/** URL-safe slug: the folder name with Norwegian letters folded down. NFC first,
 *  because a folder made on a Mac can spell å as a + ring. */
export function toSlug(folder) {
  return folder
    .normalize('NFC')
    .toLowerCase()
    .replace(/ø/g, 'o')
    .replace(/æ/g, 'ae')
    .replace(/å/g, 'a')
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
}

/** `**Dato:** ..., kl. 18:00 til 20:00` -> ['18:00', '20:00']. The end may be
 *  approximate ("til ca. 12:11"). */
export function times(dato) {
  const m = (dato ?? '').match(/kl\.?\s*(\d{1,2}[:.]\d{2})\s*(?:til|-|–)\s*(?:ca\.?\s*)?(\d{1,2}[:.]\d{2})/i)
  if (m) return [m[1].replace('.', ':'), m[2].replace('.', ':')]
  const single = (dato ?? '').match(/kl\.?\s*(\d{1,2}[:.]\d{2})/i)
  return single ? [single[1].replace('.', ':'), null] : [null, null]
}

/**
 * Kind and number from the folder name, never from the prose. `series` is which
 * of the two folders it sits in. Null when the name does not say what it is: a
 * guess would put the wrong label on formal minutes.
 */
export function classify(folder, series) {
  const name = folder.normalize('NFC').toLowerCase()
  if (series === 'board') {
    const m = name.match(/-(\d+)$/)
    return m ? { kind: 'board', number: Number(m[1]) } : null
  }
  if (/-ekstraordinært-årsmøte(-|$)/.test(name)) return { kind: 'extraordinary', number: null }
  if (/-ordinært-årsmøte(-|$)/.test(name)) return { kind: 'ordinary', number: null }
  return null
}
