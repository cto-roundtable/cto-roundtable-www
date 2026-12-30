#!/usr/bin/env node
/**
 * Sync styremøter and årsmøter from the ctoroundtable-hq repo into the
 * `board_meetings` table, which is what the board portal reads.
 *
 * The markdown files stay the place the documents are written; this makes them
 * readable for board members who do not use GitHub. Upsert is by slug, so
 * re-running after an edit updates in place and never duplicates.
 *
 *   DATABASE_URL=... node scripts/sync-board-meetings.mjs [path-to-styret/møter] [--only <folder>]
 *
 * Defaults to ../ctoroundtable-hq/styret/møter relative to this repo. Årsmøter
 * are read from årsmøter/ in the same checkout. --only syncs one meeting folder
 * and leaves the rest as they are, which matters when another referat has been
 * edited after its protocol was signed.
 *
 * Conventions it relies on (see ctoroundtable-hq/styret/README.md):
 *   - one folder per meeting, named YYYY-MM-DD-styremøte-N
 *   - agenda.md and (once written) referat.md inside it
 *   - an årsmøte: årsmøter/YYYY-MM-DD-ekstraordinært-årsmøte (or -ordinært-),
 *     with protokoll.md instead of referat.md (kind, hq migration 058)
 *   - the document opens with a single `# ` title line
 *   - a `**Dato:**` line that may carry `kl. HH:MM til HH:MM`
 *   - a `**Sted:**` line
 * Date and meeting number come from the folder name, not the prose, because the
 * folder name is machine-written and the prose is not.
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { neon } from '@neondatabase/serverless'
import { classify, times, toSlug } from './board-meeting-files.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_DIR = resolve(HERE, '../../ctoroundtable-hq/styret/møter')

const { values, positionals } = parseArgs({ options: { only: { type: 'string' } }, allowPositionals: true })
const only = values.only?.normalize('NFC')
const dir = positionals[0] ? resolve(positionals[0]) : DEFAULT_DIR
const databaseUrl = process.env.DATABASE_URL

if (!databaseUrl) {
  console.error('DATABASE_URL is not set.')
  process.exit(1)
}
if (!existsSync(dir)) {
  console.error(`Meeting folder not found: ${dir}`)
  console.error('Pass the path to ctoroundtable-hq/styret/møter as the first argument.')
  process.exit(1)
}

/** Pull the `# ` title off the top and hand back the body without it: the page
 *  renders the title from its own columns, so keeping it would show it twice. */
function splitTitle(md) {
  const lines = md.split(/\r?\n/)
  const i = lines.findIndex((l) => l.trim() !== '')
  if (i === -1) return { title: null, body: md }
  const m = lines[i].match(/^#\s+(.*)$/)
  if (!m) return { title: null, body: md }
  return { title: m[1].trim(), body: lines.slice(i + 1).join('\n').replace(/^\s+/, '') }
}

/** `**Sted:** Café Tekehtopa, ...` -> the value, with any trailing parenthetical
 *  aside left in place: it is usually the useful bit ("styrerommet"). */
function field(md, label) {
  const m = md.match(new RegExp(`^\\*\\*${label}:\\*\\*\\s*(.+)$`, 'm'))
  return m ? m[1].trim() : null
}

/** Oslo is UTC+2 in summer, UTC+1 in winter. Build the instant by formatting a
 *  candidate UTC time in Europe/Oslo and correcting by the difference, which is
 *  exact for every hour that is not inside a DST transition. Board meetings are
 *  in the evening, so they never are. */
function osloInstant(dateStr, hhmm) {
  if (!hhmm) return null
  const [h, min] = hhmm.split(':').map(Number)
  const naive = Date.UTC(
    ...dateStr.split('-').map((n, i) => (i === 1 ? Number(n) - 1 : Number(n))),
    h,
    min,
  )
  // sv-SE formats as "YYYY-MM-DD HH:mm:ss"; the T makes it an ISO string Date parses.
  const asOslo = new Date(naive).toLocaleString('sv-SE', { timeZone: 'Europe/Oslo' })
  const offset = new Date(`${asOslo.replace(' ', 'T')}Z`).getTime() - naive
  return new Date(naive - offset).toISOString()
}

/** The dated meeting folders in one of the two series, oldest first. */
function meetingFolders(root, series, sourcePrefix, minutesFile) {
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}-/.test(d.name))
    .map((d) => ({ root, series, sourcePrefix, minutesFile, folder: d.name }))
    .sort((a, b) => a.folder.localeCompare(b.folder))
}

const sql = neon(databaseUrl)
const generalDir = resolve(dir, '../../årsmøter')
let folders = meetingFolders(dir, 'board', 'styret/møter', 'referat.md')
if (existsSync(generalDir)) {
  folders.push(...meetingFolders(generalDir, 'general', 'årsmøter', 'protokoll.md'))
} else {
  console.warn(`  no årsmøter folder at ${generalDir}, syncing styremøter only`)
}

if (only) folders = folders.filter((f) => f.folder.normalize('NFC') === only)

if (folders.length === 0) {
  console.error(only ? `No meeting folder named ${only}` : `No meeting folders (YYYY-MM-DD-...) found in ${dir}`)
  process.exit(1)
}

let synced = 0
const drift = []
for (const { root, series, sourcePrefix, minutesFile, folder } of folders) {
  const type = classify(folder, series)
  if (!type) {
    console.warn(`  skip ${folder}: the folder name does not say which meeting it is`)
    continue
  }
  const agendaPath = join(root, folder, 'agenda.md')
  const referatPath = join(root, folder, minutesFile)

  const agendaRaw = existsSync(agendaPath) ? readFileSync(agendaPath, 'utf8') : null
  const referatRaw = existsSync(referatPath) ? readFileSync(referatPath, 'utf8') : null

  if (!agendaRaw && !referatRaw) {
    console.warn(`  skip ${folder}: neither agenda.md nor ${minutesFile}`)
    continue
  }

  const meetingDate = folder.slice(0, 10)
  const { kind, number } = type
  const slug = toSlug(folder)

  const agenda = agendaRaw ? splitTitle(agendaRaw) : { title: null, body: null }
  const referat = referatRaw ? splitTitle(referatRaw) : { title: null, body: null }

  const meta = agendaRaw ?? referatRaw
  const [from, to] = times(field(meta, 'Dato'))
  const location = field(meta, 'Sted')
  // A written referat is what makes a meeting past tense. Nothing else in these
  // files reliably says whether it happened.
  const status = referatRaw ? 'held' : 'upcoming'
  const title = agenda.title ?? referat.title ?? (kind === 'board' ? `Styremøte nr. ${number}` : 'Årsmøte')

  await sql`
    INSERT INTO board_meetings
      (slug, kind, number, meeting_date, starts_at, ends_at, title, location, status,
       agenda_md, minutes_md, source_path, synced_at)
    VALUES
      (${slug}, ${kind}, ${number}, ${meetingDate},
       ${osloInstant(meetingDate, from)}, ${osloInstant(meetingDate, to)},
       ${title}, ${location}, ${status},
       ${agenda.body}, ${referat.body}, ${`${sourcePrefix}/${folder}`}, now())
    ON CONFLICT (slug) DO UPDATE SET
      kind         = EXCLUDED.kind,
      number       = EXCLUDED.number,
      meeting_date = EXCLUDED.meeting_date,
      starts_at    = EXCLUDED.starts_at,
      ends_at      = EXCLUDED.ends_at,
      title        = EXCLUDED.title,
      location     = EXCLUDED.location,
      status       = EXCLUDED.status,
      agenda_md    = EXCLUDED.agenda_md,
      minutes_md   = EXCLUDED.minutes_md,
      source_path  = EXCLUDED.source_path,
      synced_at    = now(),
      updated_at   = now()
  `

  console.log(
    `  ${slug}  ${kind.padEnd(13)} ${status.padEnd(8)} agenda:${agendaRaw ? 'ja' : 'nei'} ${minutesFile.replace('.md', '')}:${referatRaw ? 'ja' : 'nei'}`,
  )
  synced++

  // Drift check. An issued protocol froze a copy of the referat and recorded its
  // sha256; the signatures hang on that text. If the referat has moved since,
  // the portal still serves the protocol that was signed, which is correct — but
  // somebody has to be told, or the two quietly say different things forever.
  if (referat.body) {
    const bodySha = createHash('sha256').update(referat.body, 'utf8').digest('hex')
    const drifted = await sql`
      SELECT version, content_sha256, issued_at,
             (SELECT count(*) FROM board_protocol_signatures s WHERE s.protocol_id = p.id) AS signatures
      FROM board_protocols p
      WHERE p.meeting_slug = ${slug} AND p.superseded_at IS NULL AND p.content_sha256 <> ${bodySha}
      LIMIT 1
    `.catch((err) => {
      // Before migration 018 is applied the table is simply not there, and that
      // must not stop a sync. Anything else is a real failure and stays loud.
      if (/relation .*board_protocol/i.test(err?.message ?? '')) return []
      throw err
    })
    const hit = drifted[0]
    if (hit) {
      drift.push({ slug, version: Number(hit.version), signatures: Number(hit.signatures) })
      console.warn(
        `    ! referatet er endret etter at protokoll v${hit.version} ble utstedt` +
          `${Number(hit.signatures) > 0 ? ` (${hit.signatures} signatur(er) gjelder den gamle teksten)` : ''}`,
      )
    }
  }
}

console.log(`\nSynced ${synced} meeting${synced === 1 ? '' : 's'} from ${dir}`)

if (drift.length > 0) {
  console.warn(
    `\n${drift.length} m\u00f8te(r) har en utstedt protokoll som ikke lenger matcher referatet:`,
  )
  for (const d of drift) {
    console.warn(`  ${d.slug}: protokoll v${d.version}, ${d.signatures} signatur(er)`)
  }
  console.warn('Utsted ny versjon i portalen hvis endringen skal gjelde. Den gamle blir st\u00e5ende som erstattet.')
}
