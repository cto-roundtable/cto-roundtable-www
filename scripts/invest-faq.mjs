#!/usr/bin/env node
/**
 * An offering's FAQ (invest_faq_items, ctoroundtable-hq migration 054) from a box: read
 * it, or load items from a JSON file. The committee edits it in the portal
 * (/member/invest/<slug>/komite/sporsmal); this is for loading a first set and for a look.
 *
 *   DATABASE_URL=... node scripts/invest-faq.mjs show ctori-4
 *   DATABASE_URL=... node scripts/invest-faq.mjs import ctori-4 ./faq.json [--by c8206] [--confirm]
 *
 * The file: { "offering": "<slug>", "items": [ { section, position?, question, answer,
 * status?: draft|published|retired, origin?: [{kind, label, date?, ref?}] } ] }.
 * `import` adds the items whose question the offering does not have yet (so a re-run adds
 * nothing) and changes no existing item. Without --confirm it only says what it would add.
 * The FAQ content is member material: keep the file out of every repo.
 */
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { neon } from '@neondatabase/serverless'

const log = (...a) => console.error(...a)
function fail(msg) {
  log(`FAIL  ${msg}`)
  process.exit(1)
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    by: { type: 'string' },
    confirm: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h' },
  },
})
const [command, slug, file] = positionals
if (values.help || !command || !slug) {
  log('Usage: invest-faq.mjs show <slug> | import <slug> <file.json> [--by <who>] [--confirm]')
  process.exit(values.help ? 0 : 1)
}
if (!process.env.DATABASE_URL) fail('DATABASE_URL is not set')
const sql = neon(process.env.DATABASE_URL)
const [offering] = await sql`SELECT id, slug, name FROM invest_offerings WHERE slug = ${slug}`
if (!offering) fail(`no offering "${slug}"`)

const items = await sql`
  SELECT id, section, position, question, status, jsonb_array_length(origin) AS origins
  FROM invest_faq_items WHERE offering_id = ${offering.id} ORDER BY position, created_at
`

if (command === 'show') {
  log(`${offering.name} (${offering.slug}): ${items.length} FAQ items`)
  for (const it of items) log(`  ${String(it.position).padStart(4)}  ${it.status.padEnd(9)}  [${it.section}] ${it.question}`)
  process.exit(0)
}

if (command !== 'import') fail(`unknown command "${command}"`)
if (!file) fail('import needs a file')
let data
try {
  data = JSON.parse(readFileSync(file, 'utf8'))
} catch (e) {
  fail(`cannot read ${file}: ${e.message}`)
}
if (data.offering && data.offering !== slug) fail(`the file is for "${data.offering}", not "${slug}"`)
if (!Array.isArray(data.items)) fail('the file has no items array')

const have = new Set(items.map((it) => it.question.trim()))
const start = items.length ? Math.max(...items.map((it) => Number(it.position))) : 0
const fresh = data.items.filter((it) => !have.has(String(it.question ?? '').trim()))
log(`${data.items.length} in the file, ${data.items.length - fresh.length} already there, ${fresh.length} to add`)
for (const [i, it] of fresh.entries()) {
  for (const k of ['section', 'question', 'answer']) if (!String(it[k] ?? '').trim()) fail(`item ${i + 1}: no ${k}`)
  log(`  would add  [${it.section}] ${it.question}`)
}
if (!fresh.length) process.exit(0)
if (!values.confirm) {
  log('Nothing written. Run again with --confirm to add them.')
  process.exit(0)
}
const who = `cli:invest-faq:import${values.by ? `:${values.by}` : ''}`
await sql.transaction([
  sql`SELECT set_config('app.changed_by', ${who}, true)`,
  ...fresh.map(
    (it, i) => sql`
      INSERT INTO invest_faq_items (offering_id, section, position, question, answer, status, origin)
      VALUES (${offering.id}, ${String(it.section).trim()}, ${start + (Number(it.position) || (i + 1) * 10)},
              ${String(it.question).trim()}, ${String(it.answer).trim()}, ${it.status ?? 'draft'},
              ${JSON.stringify(it.origin ?? [])})
    `,
  ),
])
log(`ok    added ${fresh.length} items to ${slug} (audit: ${who})`)
