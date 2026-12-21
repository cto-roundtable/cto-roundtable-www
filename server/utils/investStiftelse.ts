// The stiftelse export: the two tables of the stiftelsesdokument (Stiftere, Aksjetegning)
// plus the board's ID numbers, from every committed row. The ONLY place in the portal that
// decrypts a national ID number (decisions/2026-12-21-fnr-only-snorre.md in ctori-4).
//
// Gate, in this order, nothing read before it holds:
//   1. the offering is one the caller may see (requireVisibleOffering);
//   2. the caller is a PII reader (NUXT_PII_READER_PERSON_IDS: Snorre), else the 404;
//   3. the session was issued in the last 10 minutes (REAUTH_WINDOW_MS), else 403 {code: 'reauth'};
//   4. the key is configured, else 503.
// Every attempt past step 1, refusals included, is one api_audit_log row (who, which
// offering, how many numbers were decrypted). The response is no-store and never cached.
//
// Who is in it: phase committed, signed or paid. A holding is written with its org nr and
// "Representert ved"; a person (personal subscriber) with their own number. Swedes with
// their Swedish number (Brreg's template allows the home-country number for a foreign
// founder, formation/sweden-signing.md §2). The representative's own number is NOT in the
// Stiftere table (neither aksjeloven §2-3 nor Brreg's template asks for it); a board
// member's is in the separate board table, for the registermelding in Altinn.

import { decryptNationalId, type PiiKeyring } from './pii.ts'

export interface StiftelseSourceRow {
  personId: string
  name: string
  legalName: string | null
  email: string | null
  phone: string | null
  amountNok: number
  vehicle: string | null
  boardRole: string | null
  signingMethod: string | null
  holdingName: string | null
  holdingOrgNumber: string | null
  holdingCountry: string | null
  holdingAddress: string | null
  personalAddress: string | null
  idCountry: string | null
  idKind: string | null
  idCiphertext: Buffer | null
  idKeyVersion: number | null
}

export interface Stifter {
  navn: string
  id: string
  idType: string
  adresse: string
  representertVed: string
  epost: string
  telefon: string
  signering: string
}

export interface Tegning {
  navn: string
  antallAksjer: number
  tegningsbelop: number
  andel: string
}

export interface StyreRad {
  navn: string
  rolle: string
  id: string
  idType: string
}

export interface Stiftelse {
  stiftere: Stifter[]
  aksjetegning: Tegning[]
  sum: { antallAksjer: number; tegningsbelop: number }
  styret: StyreRad[]
  /** Who is in the export without a number they should have given. */
  mangler: string[]
  decrypted: number
}

const ROLE = { chair: 'Styreleder', member: 'Styremedlem', deputy: 'Varamedlem' } as Record<string, string>

/** Build the export. Pure apart from decrypting with the ring it is given. Pålydende NOK 1, no overkurs (CTORI3). */
export function buildStiftelse(rows: StiftelseSourceRow[], ring: PiiKeyring | null): Stiftelse {
  let decrypted = 0
  const mangler: string[] = []
  const idOf = (r: StiftelseSourceRow): string | null => {
    if (!r.idCiphertext || !r.idKind || !r.idCountry || !r.idKeyVersion || !ring) return null
    decrypted++
    return decryptNationalId(
      ring,
      { personId: r.personId, country: r.idCountry, kind: r.idKind },
      r.idCiphertext,
      r.idKeyVersion,
    )
  }
  const total = rows.reduce((a, r) => a + r.amountNok, 0)
  const stiftere: Stifter[] = []
  const aksjetegning: Tegning[] = []
  const styret: StyreRad[] = []
  for (const r of rows) {
    const person = r.legalName || r.name
    const ownId = r.vehicle === 'personal' || r.boardRole ? idOf(r) : null
    if (r.vehicle === 'holding') {
      stiftere.push({
        navn: r.holdingName ?? '',
        id: r.holdingOrgNumber ?? '',
        idType: r.holdingCountry === 'SE' ? 'organisationsnummer (SE)' : 'organisasjonsnummer',
        adresse: r.holdingAddress ?? '',
        representertVed: person,
        epost: r.email ?? '',
        telefon: r.phone ?? '',
        signering: r.signingMethod ?? '',
      })
      if (!r.holdingOrgNumber) mangler.push(`${person}: org nr`)
    } else {
      stiftere.push({
        navn: person,
        id: ownId ?? '',
        idType: r.idKind ?? '',
        adresse: r.personalAddress ?? '',
        representertVed: '',
        epost: r.email ?? '',
        telefon: r.phone ?? '',
        signering: r.signingMethod ?? '',
      })
      if (!ownId) mangler.push(`${person}: ID-nummer`)
    }
    aksjetegning.push({
      navn: r.vehicle === 'holding' ? (r.holdingName ?? person) : person,
      antallAksjer: r.amountNok,
      tegningsbelop: r.amountNok,
      andel: total ? `${((r.amountNok / total) * 100).toFixed(2)} %` : '',
    })
    if (r.boardRole) {
      styret.push({ navn: person, rolle: ROLE[r.boardRole] ?? r.boardRole, id: ownId ?? '', idType: r.idKind ?? '' })
      if (!ownId && r.vehicle === 'holding') mangler.push(`${person}: ID-nummer (styret)`)
    }
  }
  return { stiftere, aksjetegning, sum: { antallAksjer: total, tegningsbelop: total }, styret, mangler, decrypted }
}

function csvCell(v: unknown): string {
  const s = String(v ?? '')
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
  return /[",;\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** Three tables in one CSV, separated by a blank line and a title row. */
export function stiftelseCsv(s: Stiftelse): string {
  const lines: string[] = []
  const row = (cells: unknown[]) => lines.push(cells.map(csvCell).join(';'))
  row(['Stiftere'])
  row([
    'Navn',
    'Fødsels- eller organisasjonsnummer',
    'Type',
    'Adresse',
    'Representert ved',
    'E-post',
    'Telefon',
    'Signering',
  ])
  for (const x of s.stiftere)
    row([x.navn, x.id, x.idType, x.adresse, x.representertVed, x.epost, x.telefon, x.signering])
  lines.push('')
  row(['Aksjetegning'])
  row(['Navn', 'Antall aksjer', 'Tegningsbeløp', 'Andel'])
  for (const x of s.aksjetegning) row([x.navn, x.antallAksjer, x.tegningsbelop, x.andel])
  row(['Sum', s.sum.antallAksjer, s.sum.tegningsbelop, '100 %'])
  lines.push('')
  row(['Styret'])
  row(['Navn', 'Rolle', 'Fødselsnummer / D-nummer', 'Type'])
  for (const x of s.styret) row([x.navn, x.rolle, x.id, x.idType])
  if (s.mangler.length) {
    lines.push('')
    row(['Mangler'])
    for (const m of s.mangler) row([m])
  }
  return `﻿${lines.join('\r\n')}\r\n`
}

const toBuf = (v: unknown): Buffer | null => {
  if (v === null || v === undefined) return null
  if (typeof v === 'string') return Buffer.from(v.startsWith('\\x') ? v.slice(2) : v, 'hex')
  return Buffer.from(v as Uint8Array)
}

const addr = (street: unknown, pc: unknown, city: unknown, cc: unknown) =>
  street ? `${street}, ${pc} ${city}${String(cc ?? 'NO').trim() !== 'NO' ? `, ${String(cc).trim()}` : ''}` : null

/** The committed rows, with ciphertext. Called only after the gate in the route. */
export async function readStiftelseRows(offeringId: string): Promise<StiftelseSourceRow[]> {
  const sql = useDatabase()
  const rows = (await sql`
    SELECT s.person_id, p.name, s.legal_name, s.amount_nok, s.vehicle, s.board_role, s.signing_method,
           org.name AS holding_name, org.org_number, org.registry_country,
           oa.street AS o_street, oa.postal_code AS o_pc, oa.city AS o_city, oa.country_code AS o_cc,
           pa.street AS p_street, pa.postal_code AS p_pc, pa.city AS p_city, pa.country_code AS p_cc,
           (SELECT value FROM contact_infos WHERE person_id = s.person_id AND type = 'email'
             ORDER BY is_primary DESC, created_at LIMIT 1) AS email,
           (SELECT value FROM contact_infos WHERE person_id = s.person_id AND type = 'phone'
             ORDER BY is_primary DESC, created_at DESC LIMIT 1) AS phone,
           n.country_code AS id_country, n.kind AS id_kind, n.ciphertext, n.key_version
    FROM invest_subscriptions s
    JOIN persons p ON p.id = s.person_id
    LEFT JOIN organizations org ON org.id = s.organization_id
    LEFT JOIN LATERAL (SELECT * FROM postal_addresses WHERE organization_id = s.organization_id
                        ORDER BY coalesce(confirmed_at, observed_at) DESC LIMIT 1) oa ON true
    LEFT JOIN LATERAL (SELECT * FROM postal_addresses WHERE person_id = s.person_id
                        ORDER BY coalesce(confirmed_at, observed_at) DESC LIMIT 1) pa ON true
    LEFT JOIN person_national_ids n ON n.person_id = s.person_id
    WHERE s.offering_id = ${offeringId} AND s.phase IN ('committed', 'signed', 'paid')
    ORDER BY coalesce(org.name, s.legal_name, p.name)
  `) as any[]
  return rows.map((r) => ({
    personId: r.person_id,
    name: r.name,
    legalName: r.legal_name ?? null,
    email: r.email ?? null,
    phone: r.phone ?? null,
    amountNok: Number(r.amount_nok ?? 0),
    vehicle: r.vehicle ?? null,
    boardRole: r.board_role ?? null,
    signingMethod: r.signing_method ?? null,
    holdingName: r.holding_name ?? null,
    holdingOrgNumber: r.org_number ?? null,
    holdingCountry: r.registry_country ? String(r.registry_country).trim() : null,
    holdingAddress: addr(r.o_street, r.o_pc, r.o_city, r.o_cc),
    personalAddress: addr(r.p_street, r.p_pc, r.p_city, r.p_cc),
    idCountry: r.id_country ? String(r.id_country).trim() : null,
    idKind: r.id_kind ?? null,
    idCiphertext: toBuf(r.ciphertext),
    idKeyVersion: r.key_version ?? null,
  }))
}
