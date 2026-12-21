// The CTORI confirmation step: a member who said yes (or maybe) confirms, bindingly, that
// they are in and for how much, and fills in only what the stiftelse still needs from them.
// Snorre 2026-12-21, ctori-4 item formation. Steps 5 + 6 (+ the data half of 7) of
// research/portal-signup-mapping.md §8; Swedes per formation/sweden-signing.md.
// Schema: ctoroundtable-hq migrations 031 and 057. Pure rules: investConfirmationRules.ts.
//
// Rules that hold for every route here:
// - Same visibility as the offering (requireVisibleOffering). Writes only while the
//   offering is `committing`; the committee may LOOK while it is `interest` or `draft`.
// - Only the caller's own row, and only a yes/maybe still in interest, or a row already
//   committed (to fill in what was left). Once committed, the amount and the vehicle are
//   locked here: a change after that goes through the committee.
// - The holding's name and address come from Brreg for a Norwegian org nr, never from the
//   browser. A Swedish AB is typed (Bolagsverket has no free lookup) and checked by Luhn.
// - A national ID number is accepted only from someone the rule says must give one, only
//   when the key is configured, checksum-validated, and encrypted before the INSERT. It is
//   never read back to the member: GET says "registered" and when, nothing more.
// - Every write names its writer (setActor).

import { lookupBrreg } from './brreg.ts'
import { isAllowedAmount, listOfferingDocuments, type Offering } from './invest.ts'
import {
  type AddressInput,
  type BoardRole,
  type Country,
  canConfirm,
  confirmationOpen,
  confirmationVisible,
  type MissingField,
  missingFields,
  nationalIdReasons,
  normalizePhone,
  parseAddress,
  parseNationalId,
  parseOrgNumber,
  type Vehicle,
} from './investConfirmationRules.ts'
import { encryptNationalId, lastDigits, runtimeKeyring } from './pii.ts'

/** Documents a confirmation accepts when they are published on the offering (the tegning set). */
export const TEGNING_DOCUMENT_KEYS = ['vedtekter', 'aksjonaeravtale', 'mandat']

/** Shown next to the ID field: who can read it. Follows NUXT_PII_READER_PERSON_IDS; change both. */
export const PII_READER_LABEL = 'Snorre Edwin'

export interface Address {
  street: string
  postalCode: string
  city: string
  country: string
}

export interface HoldingView {
  id: string
  name: string
  orgNumber: string | null
  registryCountry: string | null
  address: Address | null
}

export interface ConfirmationView {
  visible: boolean
  open: boolean
  preview: boolean
  eligible: boolean
  phase: string | null
  interestLevel: string | null
  committedAt: string | null
  amountNok: number | null
  vehicle: Vehicle | null
  country: Country
  boardRole: BoardRole | null
  legalName: string
  email: string | null
  phone: string | null
  holdings: HoldingView[]
  holdingId: string | null
  personalAddress: Address | null
  nationalId: { country: string; kind: string; registeredAt: string } | null
  nationalIdAvailable: boolean
  idReasons: string[]
  readerLabel: string
  signingMethod: string | null
  signsAlone: boolean | null
  coSignerName: string | null
  coSignerEmail: string | null
  missing: MissingField[]
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))

function rowAddress(r: any, prefix = ''): Address | null {
  const street = r[`${prefix}street`]
  if (!street) return null
  return {
    street,
    postalCode: r[`${prefix}postal_code`],
    city: r[`${prefix}city`],
    country: String(r[`${prefix}country_code`] ?? 'NO').trim(),
  }
}

/** Undefined table (hq 057 not applied yet): the ID part is off, the rest works. */
function isMissingTable(err: any): boolean {
  return err?.code === '42P01' || /person_national_ids/.test(String(err?.message ?? ''))
}

async function readNationalId(personId: string): Promise<{ row: any | null; tableReady: boolean }> {
  const sql = useDatabase()
  try {
    const rows = await sql`
      SELECT country_code, kind, updated_at FROM person_national_ids WHERE person_id = ${personId}
    `
    return { row: rows[0] ?? null, tableReady: true }
  } catch (err) {
    if (isMissingTable(err)) return { row: null, tableReady: false }
    throw err
  }
}

/** The person's chapter decides the country: Swedish chapter only = SE, otherwise NO. */
async function personCountry(personId: string): Promise<Country> {
  const sql = useDatabase()
  const rows = await sql`
    SELECT array_agg(ng.slug) AS slugs
    FROM memberships m JOIN network_groups ng ON ng.id = m.group_id
    WHERE m.person_id = ${personId} AND ng.slug IN ('cto-roundtable', 'roundtable-sweden')
  `
  const slugs: string[] = rows[0]?.slugs ?? []
  return slugs.includes('roundtable-sweden') && !slugs.includes('cto-roundtable') ? 'SE' : 'NO'
}

async function readSubscription(offeringId: string, personId: string) {
  const sql = useDatabase()
  const rows = await sql`
    SELECT s.*, p.name AS person_name
    FROM persons p
    LEFT JOIN invest_subscriptions s ON s.person_id = p.id AND s.offering_id = ${offeringId}
    WHERE p.id = ${personId}
  `
  return rows[0] ?? null
}

async function readHoldings(personId: string): Promise<HoldingView[]> {
  const sql = useDatabase()
  const rows = await sql`
    SELECT org.id, org.name, org.org_number, org.registry_country,
           a.street, a.postal_code, a.city, a.country_code
    FROM person_organizations po
    JOIN organizations org ON org.id = po.organization_id
    LEFT JOIN LATERAL (
      SELECT street, postal_code, city, country_code FROM postal_addresses pa
      WHERE pa.organization_id = org.id
      ORDER BY coalesce(pa.confirmed_at, pa.observed_at) DESC LIMIT 1
    ) a ON true
    WHERE po.person_id = ${personId} AND po.relationship_type = 'owner' AND po.ended_at IS NULL
    ORDER BY org.name
  `
  return rows.map((r: any) => ({
    id: r.id,
    name: r.name,
    orgNumber: r.org_number ?? null,
    registryCountry: r.registry_country ? String(r.registry_country).trim() : null,
    address: rowAddress(r),
  }))
}

async function readContact(personId: string) {
  const sql = useDatabase()
  const rows = await sql`
    SELECT
      (SELECT value FROM contact_infos WHERE person_id = ${personId} AND type = 'email'
        ORDER BY is_primary DESC, created_at LIMIT 1) AS email,
      (SELECT value FROM contact_infos WHERE person_id = ${personId} AND type = 'phone'
        ORDER BY is_primary DESC, created_at DESC LIMIT 1) AS phone,
      a.street, a.postal_code, a.city, a.country_code
    FROM (SELECT 1) one
    LEFT JOIN LATERAL (
      SELECT street, postal_code, city, country_code FROM postal_addresses
      WHERE person_id = ${personId}
      ORDER BY coalesce(confirmed_at, observed_at) DESC LIMIT 1
    ) a ON true
  `
  const r = rows[0] ?? {}
  return { email: r.email ?? null, phone: r.phone ?? null, address: rowAddress(r) }
}

/** The member's own confirmation state: what we hold, what is missing. No ID value, ever. */
export async function getConfirmation(
  offering: Offering,
  personId: string,
  preview: boolean,
  isCommittee: boolean,
): Promise<ConfirmationView> {
  const [sub, country, holdings, contact, nid] = await Promise.all([
    readSubscription(offering.id, personId),
    personCountry(personId),
    readHoldings(personId),
    readContact(personId),
    readNationalId(personId),
  ])
  const phase = sub?.phase ?? null
  const interestLevel = sub?.interest_level ?? null
  const rawVehicle = sub?.vehicle === 'holding' || sub?.vehicle === 'personal' ? sub.vehicle : null
  // The linked holding, or the only one they own.
  const holdingId = sub?.organization_id ?? (holdings.length === 1 ? holdings[0]!.id : null)
  // "unsure" from the interest step is not an answer here: it is asked again.
  const vehicle: Vehicle | null = rawVehicle
  const holding = holdings.find((h) => h.id === holdingId) ?? null
  const boardRole = (sub?.board_role ?? null) as BoardRole | null
  const nationalIdAvailable = nid.tableReady && Boolean(runtimeKeyring())
  const facts = {
    vehicle,
    country,
    boardRole,
    holding: holding ? { orgNumber: holding.orgNumber, hasAddress: Boolean(holding.address) } : null,
    hasPersonalAddress: Boolean(contact.address),
    hasPhone: Boolean(contact.phone),
    hasNationalId: Boolean(nid.row),
  }
  return {
    visible: confirmationVisible(offering.status, isCommittee),
    open: confirmationOpen(offering.status),
    preview,
    eligible: canConfirm(sub?.phase ? { phase: sub.phase, interestLevel } : null),
    phase,
    interestLevel,
    committedAt: sub?.committed_at ?? null,
    amountNok: num(sub?.amount_nok),
    vehicle,
    country,
    boardRole,
    legalName: sub?.legal_name ?? sub?.person_name ?? '',
    email: contact.email,
    phone: contact.phone,
    holdings,
    holdingId,
    personalAddress: contact.address,
    nationalId: nid.row
      ? { country: String(nid.row.country_code).trim(), kind: nid.row.kind, registeredAt: nid.row.updated_at }
      : null,
    nationalIdAvailable,
    idReasons: nationalIdReasons(facts),
    readerLabel: PII_READER_LABEL,
    signingMethod: sub?.signing_method ?? null,
    signsAlone: sub?.signs_alone ?? null,
    coSignerName: sub?.co_signer_name ?? null,
    coSignerEmail: sub?.co_signer_email ?? null,
    missing: missingFields(facts),
  }
}

// ------------------------------------------------------------------ the write ---

export interface ConfirmationInput {
  decline: boolean
  confirm: boolean
  amountNok: number | null
  vehicle: Vehicle | null
  legalName: string | null
  /** An owned holding by id, or a holding by register number. */
  holding:
    | { id: string }
    | { country: Country; orgNumber: string; name: string | null; address: AddressInput | null }
    | null
  holdingAddress: AddressInput | null
  address: AddressInput | null
  phone: string | null
  nationalId: { country: Country; value: string } | null
  signingMethod: 'bankid_no' | 'bankid_se' | 'paper' | null
  signsAlone: boolean | null
  coSigner: { name: string; email: string } | null
}

const bad = (message: string) => createError({ statusCode: 400, message })
const text = (v: unknown, max: number) => {
  if (v === null || v === undefined) return null
  const s = String(v).trim().replace(/\s+/g, ' ').slice(0, max)
  return s || null
}

/** Validate the body, or throw a 400 with a message key. Pure apart from Nitro's createError. */
export function parseConfirmationInput(offering: Offering, body: any, country: Country): ConfirmationInput {
  if (body?.decline === true) {
    return {
      decline: true,
      confirm: false,
      amountNok: null,
      vehicle: null,
      legalName: null,
      holding: null,
      holdingAddress: null,
      address: null,
      phone: null,
      nationalId: null,
      signingMethod: null,
      signsAlone: null,
      coSigner: null,
    }
  }
  const amountNok = body?.amountNok === null || body?.amountNok === undefined ? null : Number(body.amountNok)
  if (amountNok !== null && !isAllowedAmount(offering, amountNok)) throw bad('invest.errors.amount')
  const vehicle = body?.vehicle ?? null
  if (vehicle !== null && vehicle !== 'holding' && vehicle !== 'personal') throw bad('invest.errors.vehicle')

  let holding: ConfirmationInput['holding'] = null
  if (body?.holding?.id) holding = { id: String(body.holding.id) }
  else if (body?.holding?.orgNumber) {
    const hc: Country = body.holding.country === 'SE' ? 'SE' : 'NO'
    const orgNumber = parseOrgNumber(hc, String(body.holding.orgNumber))
    if (!orgNumber) throw bad(hc === 'NO' ? 'invest.confirm.errors.orgNumberNo' : 'invest.confirm.errors.orgNumberSe')
    const address = body.holding.address ? parseAddress(body.holding.address) : null
    if (body.holding.address && !address) throw bad('invest.confirm.errors.address')
    holding = { country: hc, orgNumber, name: text(body.holding.name, 200), address }
    if (hc === 'SE' && (!holding.name || !holding.address)) throw bad('invest.confirm.errors.abDetails')
  }

  const addrOf = (v: any) => {
    if (!v) return null
    const a = parseAddress(v)
    if (!a) throw bad('invest.confirm.errors.address')
    return a
  }

  let phone: string | null = null
  if (body?.phone) {
    phone = normalizePhone(String(body.phone), country)
    if (!phone) throw bad('invest.confirm.errors.phone')
  }

  let nationalId: ConfirmationInput['nationalId'] = null
  if (body?.nationalId?.value) {
    const c: Country = body.nationalId.country === 'SE' ? 'SE' : 'NO'
    nationalId = { country: c, value: String(body.nationalId.value) }
  }

  const sm = body?.signingMethod ?? null
  if (sm !== null && !['bankid_no', 'bankid_se', 'paper'].includes(sm)) throw bad('invest.confirm.errors.signing')
  const signsAlone = typeof body?.signsAlone === 'boolean' ? body.signsAlone : null
  let coSigner: ConfirmationInput['coSigner'] = null
  if (signsAlone === false) {
    const name = text(body?.coSigner?.name, 200)
    const email = text(body?.coSigner?.email, 200)
    if (!name || !email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('invest.confirm.errors.coSigner')
    coSigner = { name, email }
  }

  return {
    decline: false,
    confirm: body?.confirm === true,
    amountNok,
    vehicle,
    legalName: text(body?.legalName, 200),
    holding,
    holdingAddress: addrOf(body?.holdingAddress),
    address: addrOf(body?.address),
    phone,
    nationalId,
    signingMethod: sm,
    signsAlone,
    coSigner,
  }
}

/** Find or create the holding by its register number; Norwegian name and address from Brreg. */
async function resolveHolding(
  personId: string,
  h: { country: Country; orgNumber: string; name: string | null; address: AddressInput | null },
): Promise<string> {
  const sql = useDatabase()
  let name = h.name
  let orgForm: string | null = h.country === 'SE' ? 'AB' : null
  let address: AddressInput | null = h.address
  let source = 'member'
  if (h.country === 'NO') {
    const company = await lookupBrreg(h.orgNumber)
    if (!company) throw bad('invest.confirm.errors.brregUnknown')
    if (company.defunct) throw bad('invest.confirm.errors.brregDefunct')
    name = company.name
    orgForm = company.orgForm
    if (company.address) {
      address = {
        street: company.address.street,
        postalCode: company.address.postalCode,
        city: company.address.city,
        country: company.address.country === 'SE' ? 'SE' : 'NO',
      }
      source = 'brreg'
    }
  }
  const [, rows] = (await sql.transaction([
    setActor(sql, `portal:${personId}`),
    sql`
    INSERT INTO organizations (name, org_number, registry_country, org_form, role)
    VALUES (${name}, ${h.orgNumber}, ${h.country}, ${orgForm}, 'holding')
    ON CONFLICT (registry_country, org_number) WHERE org_number IS NOT NULL
    DO UPDATE SET org_form = COALESCE(organizations.org_form, EXCLUDED.org_form)
    RETURNING id
  `,
  ])) as any[]
  const orgId = rows[0]!.id as string
  const writes = [
    setActor(sql, `portal:${personId}`),
    sql`
      INSERT INTO person_organizations (person_id, organization_id, relationship_type)
      VALUES (${personId}, ${orgId}, 'owner')
      ON CONFLICT (person_id, organization_id) WHERE relationship_type = 'owner' DO NOTHING
    `,
  ]
  if (address) {
    // A new observation only when the holding has no address yet: an existing one is not overwritten.
    writes.push(sql`
      INSERT INTO postal_addresses (organization_id, street, postal_code, city, country_code, source, observed_at, confirmed_at)
      SELECT ${orgId}, ${address.street}, ${address.postalCode}, ${address.city}, ${address.country}, ${source}, now(), now()
      WHERE NOT EXISTS (SELECT 1 FROM postal_addresses WHERE organization_id = ${orgId})
    `)
  }
  await sql.transaction(writes)
  return orgId
}

/**
 * Save what the member sent, then, with `confirm`, bind: phase committed, committed_at,
 * the final amount and vehicle. A confirmation is refused while anything is still missing,
 * except the ID number when the key is not configured yet (it is asked later then).
 * Returns the fresh view and, once, the last two digits of an ID number just saved.
 */
export async function saveConfirmation(
  offering: Offering,
  personId: string,
  body: unknown,
  ctx: { ip: string | null; preview: boolean; isCommittee: boolean },
): Promise<{ view: ConfirmationView; savedIdEnding: string | null }> {
  if (!confirmationOpen(offering.status))
    throw createError({ statusCode: 409, message: 'invest.confirm.errors.notOpen' })
  const sql = useDatabase()
  const before = await getConfirmation(offering, personId, ctx.preview, ctx.isCommittee)
  if (!before.eligible) throw createError({ statusCode: 409, message: 'invest.confirm.errors.notEligible' })
  const input = parseConfirmationInput(offering, body, before.country)
  const committed = before.phase === 'committed'

  if (input.decline) {
    if (committed) throw createError({ statusCode: 409, message: 'invest.confirm.errors.locked' })
    await sql.transaction([
      setActor(sql, `portal:${personId}`),
      sql`
        UPDATE invest_subscriptions SET phase = 'declined', interest_level = NULL
        WHERE offering_id = ${offering.id} AND person_id = ${personId} AND phase = 'interest'
      `,
    ])
    return { view: await getConfirmation(offering, personId, ctx.preview, ctx.isCommittee), savedIdEnding: null }
  }

  // Once bound, amount and vehicle stay as confirmed (a change goes through the committee).
  if (committed) {
    if (input.amountNok !== null && input.amountNok !== before.amountNok)
      throw createError({ statusCode: 409, message: 'invest.confirm.errors.locked' })
    if (input.vehicle !== null && input.vehicle !== before.vehicle)
      throw createError({ statusCode: 409, message: 'invest.confirm.errors.locked' })
    const sameHolding = input.holding && 'id' in input.holding && input.holding.id === before.holdingId
    if (input.holding && before.holdingId && !sameHolding && !before.missing.includes('holding'))
      throw createError({ statusCode: 409, message: 'invest.confirm.errors.locked' })
  }
  const vehicle = committed ? before.vehicle : (input.vehicle ?? before.vehicle)
  const amountNok = committed ? before.amountNok : (input.amountNok ?? before.amountNok)

  // The holding: one they own (by id), or one by register number (Brreg for NO).
  let organizationId: string | null = vehicle === 'holding' ? before.holdingId : null
  if (vehicle === 'holding' && input.holding) {
    if ('id' in input.holding) {
      const owned = before.holdings.find((h) => h.id === (input.holding as { id: string }).id)
      if (!owned) throw bad('invest.confirm.errors.holding')
      organizationId = owned.id
    } else {
      organizationId = await resolveHolding(personId, input.holding)
    }
  }
  if (vehicle === 'holding' && organizationId && input.holdingAddress) {
    const h = before.holdings.find((x) => x.id === organizationId)
    // Typed only where Brreg had none (or for a Swedish AB): never over a register address.
    if (!h?.address) {
      await sql.transaction([
        setActor(sql, `portal:${personId}`),
        sql`
          INSERT INTO postal_addresses (organization_id, street, postal_code, city, country_code, source, observed_at, confirmed_at)
          SELECT ${organizationId}, ${input.holdingAddress.street}, ${input.holdingAddress.postalCode},
                 ${input.holdingAddress.city}, ${input.holdingAddress.country}, 'member', now(), now()
          WHERE NOT EXISTS (SELECT 1 FROM postal_addresses WHERE organization_id = ${organizationId})
        `,
      ])
    }
  }

  const writes: any[] = [setActor(sql, `portal:${personId}`)]
  if (input.address && vehicle === 'personal') {
    writes.push(sql`
      INSERT INTO postal_addresses (person_id, street, postal_code, city, country_code, source, observed_at, confirmed_at)
      VALUES (${personId}, ${input.address.street}, ${input.address.postalCode}, ${input.address.city},
              ${input.address.country}, 'member', now(), now())
    `)
  }
  if (input.phone && !before.phone) {
    writes.push(sql`
      INSERT INTO contact_infos (person_id, type, label, value, is_primary)
      SELECT ${personId}, 'phone', 'mobil', ${input.phone},
             NOT EXISTS (SELECT 1 FROM contact_infos WHERE person_id = ${personId} AND type = 'phone' AND is_primary)
    `)
  }

  // The ID number: only from someone the rule asks, only with a key, encrypted before the INSERT.
  let savedIdEnding: string | null = null
  if (input.nationalId) {
    const reasons = nationalIdReasons({ vehicle, country: before.country, boardRole: before.boardRole })
    if (!reasons.length) throw bad('invest.confirm.errors.idNotNeeded')
    const ring = runtimeKeyring()
    if (!ring || !before.nationalIdAvailable)
      throw createError({ statusCode: 409, message: 'invest.confirm.errors.idUnavailable' })
    const parsed = parseNationalId(input.nationalId.country, input.nationalId.value)
    if (!parsed)
      throw bad(input.nationalId.country === 'NO' ? 'invest.confirm.errors.fnr' : 'invest.confirm.errors.personnummer')
    const ctxId = { personId, country: input.nationalId.country, kind: parsed.kind }
    const { ciphertext, keyVersion } = encryptNationalId(ring, ctxId, parsed.value)
    writes.push(sql`
      INSERT INTO person_national_ids (person_id, country_code, kind, ciphertext, key_version, source)
      VALUES (${personId}, ${input.nationalId.country}, ${parsed.kind}, ${`\\x${ciphertext.toString('hex')}`}::bytea, ${keyVersion}, 'member')
      ON CONFLICT (person_id) DO UPDATE SET
        country_code = EXCLUDED.country_code, kind = EXCLUDED.kind,
        ciphertext = EXCLUDED.ciphertext, key_version = EXCLUDED.key_version, source = 'member'
    `)
    savedIdEnding = lastDigits(parsed.value)
  }

  // The fields on the row itself. Swedish ones only where they apply.
  const swedishHolding =
    vehicle === 'holding' &&
    ((input.holding && 'country' in input.holding && input.holding.country === 'SE') ||
      before.holdings.find((h) => h.id === organizationId)?.registryCountry === 'SE')
  const signingMethod = input.signingMethod ?? before.signingMethod
  const signsAlone = swedishHolding ? (input.signsAlone ?? before.signsAlone) : null
  const coName = swedishHolding && signsAlone === false ? (input.coSigner?.name ?? before.coSignerName) : null
  const coEmail = swedishHolding && signsAlone === false ? (input.coSigner?.email ?? before.coSignerEmail) : null
  writes.push(sql`
    UPDATE invest_subscriptions SET
      amount_nok      = ${amountNok},
      vehicle         = ${vehicle},
      organization_id = ${vehicle === 'holding' ? organizationId : null},
      legal_name      = COALESCE(${input.legalName}, legal_name),
      signing_method  = ${signingMethod},
      signs_alone     = ${signsAlone},
      co_signer_name  = ${coName},
      co_signer_email = ${coEmail}
    WHERE offering_id = ${offering.id} AND person_id = ${personId} AND phase IN ('interest', 'committed')
  `)
  await sql.transaction(writes)

  const after = await getConfirmation(offering, personId, ctx.preview, ctx.isCommittee)
  if (input.confirm && !committed) {
    const blocking = confirmBlockers(after)
    if (blocking.length)
      throw createError({ statusCode: 400, message: 'invest.confirm.errors.missing', data: { missing: blocking } })
    if (!after.amountNok) throw bad('invest.errors.amountRequired')
    const docs = (await listOfferingDocuments(offering.id))
      .filter((d) => TEGNING_DOCUMENT_KEYS.includes(d.key))
      .map((d) => ({
        key: d.key,
        version: d.version,
        sha256: d.sha256,
        accepted_at: new Date().toISOString(),
        ip: ctx.ip,
      }))
    await sql.transaction([
      setActor(sql, `portal:${personId}`),
      sql`
        UPDATE invest_subscriptions SET
          phase = 'committed', interest_level = NULL, committed_at = COALESCE(committed_at, now()),
          legal_name = COALESCE(legal_name, ${after.legalName}),
          accepted_documents = ${JSON.stringify(docs)}::jsonb
        WHERE offering_id = ${offering.id} AND person_id = ${personId} AND phase = 'interest'
      `,
    ])
    return { view: await getConfirmation(offering, personId, ctx.preview, ctx.isCommittee), savedIdEnding }
  }
  return { view: after, savedIdEnding }
}

/** What stops a binding confirmation: every missing field, but the ID only while it can be given. */
export function confirmBlockers(
  v: Pick<
    ConfirmationView,
    | 'missing'
    | 'nationalIdAvailable'
    | 'country'
    | 'signingMethod'
    | 'vehicle'
    | 'holdings'
    | 'holdingId'
    | 'signsAlone'
  >,
): string[] {
  const out: string[] = v.missing.filter((m) => m !== 'nationalId' || v.nationalIdAvailable)
  // Swedes: how they will sign (formation/sweden-signing.md §5).
  if (v.country === 'SE' && !v.signingMethod) out.push('signingMethod')
  const h = v.holdings.find((x) => x.id === v.holdingId)
  if (v.vehicle === 'holding' && h?.registryCountry === 'SE' && v.signsAlone === null) out.push('signsAlone')
  return out
}

// ------------------------------------------------------------- the committee ---

export interface ConfirmationRow {
  name: string
  answer: string
  confirmed: boolean
  committedAt: string | null
  amountNok: number | null
  vehicle: string | null
  holding: string | null
  country: Country
  boardRole: string | null
  signingMethod: string | null
  /** Field names only, never a value. */
  missing: string[]
  nationalId: 'registered' | 'missing' | 'notNeeded'
}

/**
 * Every yes, maybe and committed row, with what is still missing. Committee only: the
 * caller checks. Names and field names; no ID number, address or phone value.
 */
export async function listConfirmations(offeringId: string): Promise<ConfirmationRow[]> {
  const sql = useDatabase()
  let idTable = true
  try {
    await sql`SELECT 1 FROM person_national_ids LIMIT 0`
  } catch (err) {
    if (!isMissingTable(err)) throw err
    idTable = false
  }
  const rows = (await sql`
    SELECT p.name, s.person_id, s.phase, s.interest_level, s.committed_at, s.amount_nok, s.vehicle,
           s.board_role, s.signing_method, s.signs_alone, org.name AS holding, org.org_number, org.registry_country,
           EXISTS (SELECT 1 FROM postal_addresses a WHERE a.organization_id = s.organization_id) AS holding_address,
           EXISTS (SELECT 1 FROM postal_addresses a WHERE a.person_id = s.person_id) AS personal_address,
           EXISTS (SELECT 1 FROM contact_infos c WHERE c.person_id = s.person_id AND c.type = 'phone') AS phone,
           (SELECT array_agg(ng.slug) FROM memberships m JOIN network_groups ng ON ng.id = m.group_id
             WHERE m.person_id = s.person_id AND ng.slug IN ('cto-roundtable', 'roundtable-sweden')) AS chapters
    FROM invest_subscriptions s
    JOIN persons p ON p.id = s.person_id
    LEFT JOIN organizations org ON org.id = s.organization_id
    WHERE s.offering_id = ${offeringId}
      AND (s.phase IN ('committed', 'signed', 'paid') OR (s.phase = 'interest' AND s.interest_level IN ('yes', 'maybe')))
    ORDER BY (s.phase = 'interest'), p.name
  `) as any[]
  const withId = new Set<string>()
  if (idTable && rows.length) {
    const ids = rows.map((r) => r.person_id)
    for (const r of (await sql`SELECT person_id FROM person_national_ids WHERE person_id = ANY(${ids}::uuid[])`) as any[])
      withId.add(r.person_id)
  }
  return rows.map((r) => {
    const slugs: string[] = r.chapters ?? []
    const country: Country = slugs.includes('roundtable-sweden') && !slugs.includes('cto-roundtable') ? 'SE' : 'NO'
    const vehicle: Vehicle | null = r.vehicle === 'holding' || r.vehicle === 'personal' ? r.vehicle : null
    const facts = {
      vehicle,
      country,
      boardRole: r.board_role ?? null,
      holding: r.org_number || r.holding ? { orgNumber: r.org_number ?? null, hasAddress: r.holding_address } : null,
      hasPersonalAddress: r.personal_address,
      hasPhone: r.phone,
      hasNationalId: withId.has(r.person_id),
    }
    const missing: string[] = missingFields(facts)
    if (country === 'SE' && !r.signing_method) missing.push('signingMethod')
    if (vehicle === 'holding' && String(r.registry_country ?? '').trim() === 'SE' && r.signs_alone === null)
      missing.push('signsAlone')
    const needsId = nationalIdReasons(facts).length > 0
    return {
      name: r.name,
      answer: r.phase === 'interest' ? r.interest_level : r.phase,
      confirmed: r.phase !== 'interest',
      committedAt: r.committed_at ?? null,
      amountNok: num(r.amount_nok),
      vehicle: r.vehicle ?? null,
      holding: r.holding ?? null,
      country,
      boardRole: r.board_role ?? null,
      signingMethod: r.signing_method ?? null,
      missing,
      nationalId: !needsId ? 'notNeeded' : withId.has(r.person_id) ? 'registered' : 'missing',
    }
  })
}
