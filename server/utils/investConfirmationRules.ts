// The pure rules of the CTORI confirmation step (ctori-4 item formation, Snorre 2026-12-21:
// "bind everyone that said yes into the system ... one last confirmation of participation,
// and then people missing information will have to fill in"). No database, no Nitro: pinned
// by tests/unit/invest-confirmation.test.ts. The SQL is in server/utils/investConfirmation.ts.
//
// Three things live here, each in one place:
// 1. checksums for every number a member types: Norwegian fødselsnummer and D-nummer
//    (mod 11), Swedish personnummer and samordningsnummer (Luhn), Norwegian org nr (mod 11),
//    Swedish organisationsnummer (Luhn);
// 2. WHO MUST GIVE AN ID NUMBER (nationalIdRequired). Change the rule there and only there;
// 3. what is missing for a person (missingFields), which both the member's form and the
//    committee's list read, so the two can never disagree.

export type Vehicle = 'holding' | 'personal'
export type Country = 'NO' | 'SE'
export type NationalIdKind = 'fnr' | 'dnr' | 'personnummer' | 'samordningsnummer'
export type BoardRole = 'chair' | 'member' | 'deputy'
export type MissingField = 'vehicle' | 'holding' | 'holdingAddress' | 'address' | 'phone' | 'nationalId'

const digits = (s: string) => s.replace(/[\s.-]/g, '')

function mod11(d: number[], weights: number[]): number | null {
  const sum = weights.reduce((acc, w, i) => acc + w * d[i]!, 0)
  const r = 11 - (sum % 11)
  if (r === 11) return 0
  if (r === 10) return null
  return r
}

function luhnOk(d: number[]): boolean {
  let sum = 0
  for (let i = 0; i < d.length; i++) {
    // From the right: the last digit is the check digit (not doubled), then every other one is.
    const fromRight = d.length - 1 - i
    let v = d[i]!
    if (fromRight % 2 === 1) {
      v *= 2
      if (v > 9) v -= 9
    }
    sum += v
  }
  return sum % 10 === 0
}

function validDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return day <= days
}

/** A Norwegian fødselsnummer or D-nummer (11 digits, two mod 11 check digits). */
export function parseNorwegianId(input: string): { kind: 'fnr' | 'dnr'; value: string } | null {
  const s = digits(input)
  if (!/^\d{11}$/.test(s)) return null
  const d = [...s].map(Number)
  const k1 = mod11(d, [3, 7, 6, 1, 8, 9, 4, 5, 2])
  const k2 = k1 === null ? null : mod11(d, [5, 4, 3, 2, 7, 6, 5, 4, 3, 2])
  if (k1 === null || k2 === null || k1 !== d[9] || k2 !== d[10]) return null
  let day = d[0]! * 10 + d[1]!
  const month = d[2]! * 10 + d[3]!
  const kind = day > 40 ? 'dnr' : 'fnr'
  if (kind === 'dnr') day -= 40
  // Synthetic test numbers (Skatteetaten, NAV) add 80 or 40 to the month: never a real person.
  if (month > 12) return null
  // The century does not matter for the check; 2000 is a leap year, so 29 Feb passes.
  if (!validDate(2000, month, day)) return null
  return { kind, value: s }
}

/**
 * A Swedish personnummer or samordningsnummer. Accepts 12 digits (YYYYMMDDNNNN) or 10
 * (YYMMDDNNNN, with "+" for someone 100 or older), returns 12 digits. Luhn on the last 10.
 */
export function parseSwedishId(
  input: string,
  now: Date = new Date(),
): { kind: 'personnummer' | 'samordningsnummer'; value: string } | null {
  const raw = input.trim()
  const plus = raw.includes('+')
  const s = raw.replace(/[\s+-]/g, '')
  let full: string
  if (/^\d{12}$/.test(s)) full = s
  else if (/^\d{10}$/.test(s)) {
    const yy = Number(s.slice(0, 2))
    const thisYear = now.getUTCFullYear()
    let year = Math.floor(thisYear / 100) * 100 + yy
    if (year > thisYear) year -= 100
    if (plus) year -= 100
    full = String(year) + s.slice(2)
  } else return null
  const ten = [...full.slice(2)].map(Number)
  if (!luhnOk(ten)) return null
  const year = Number(full.slice(0, 4))
  const month = Number(full.slice(4, 6))
  let day = Number(full.slice(6, 8))
  const kind = day > 60 ? 'samordningsnummer' : 'personnummer'
  if (kind === 'samordningsnummer') day -= 60
  if (!validDate(year, month, day)) return null
  return { kind, value: full }
}

/** A national ID for the given country, checksum-validated, or null. */
export function parseNationalId(country: Country, input: string): { kind: NationalIdKind; value: string } | null {
  if (typeof input !== 'string' || input.length > 40) return null
  return country === 'NO' ? parseNorwegianId(input) : parseSwedishId(input)
}

/** A Norwegian organisasjonsnummer: 9 digits, mod 11 with weights 3 2 7 6 5 4 3 2. */
export function parseNorwegianOrgNumber(input: string): string | null {
  const s = digits(String(input ?? ''))
  if (!/^\d{9}$/.test(s)) return null
  const d = [...s].map(Number)
  const k = mod11(d, [3, 2, 7, 6, 5, 4, 3, 2])
  return k !== null && k === d[8] ? s : null
}

/**
 * A Swedish organisationsnummer for a legal person (an AB): 10 digits, Luhn, and the
 * third digit at least 2 (a personnummer has a month there). A "16" prefix is dropped.
 */
export function parseSwedishOrgNumber(input: string): string | null {
  let s = digits(String(input ?? ''))
  if (/^16\d{10}$/.test(s)) s = s.slice(2)
  if (!/^\d{10}$/.test(s)) return null
  if (Number(s[2]) < 2) return null
  return luhnOk([...s].map(Number)) ? s : null
}

export function parseOrgNumber(country: Country, input: string): string | null {
  return country === 'NO' ? parseNorwegianOrgNumber(input) : parseSwedishOrgNumber(input)
}

/** E.164, from what a member types. A bare 8-digit number is Norwegian, 0-prefixed is Swedish. */
export function normalizePhone(input: string, country: Country): string | null {
  const s = String(input ?? '').replace(/[\s().-]/g, '')
  let out: string
  if (/^\+\d{7,15}$/.test(s)) out = s
  else if (/^00\d{7,15}$/.test(s)) out = `+${s.slice(2)}`
  else if (country === 'NO' && /^[2-9]\d{7}$/.test(s)) out = `+47${s}`
  else if (country === 'SE' && /^0\d{6,10}$/.test(s)) out = `+46${s.slice(1)}`
  else return null
  return out.length <= 16 ? out : null
}

export interface AddressInput {
  street: string
  postalCode: string
  city: string
  country: Country
}

/** A postal address from a request body, trimmed, or null when a part is missing or wrong. */
export function parseAddress(body: any): AddressInput | null {
  if (!body || typeof body !== 'object') return null
  const clean = (v: unknown, max: number) =>
    String(v ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, max)
  const street = clean(body.street, 200)
  const postalCode = clean(body.postalCode, 12).replace(/\s/g, '')
  const city = clean(body.city, 100)
  const country = body.country === 'SE' ? 'SE' : body.country === 'NO' ? 'NO' : null
  if (!street || !city || !country) return null
  if (country === 'NO' && !/^\d{4}$/.test(postalCode)) return null
  if (country === 'SE' && !/^\d{5}$/.test(postalCode)) return null
  return { street, postalCode, city, country }
}

// ---------------------------------------------------------------- who gives an ID ---

export interface IdRuleInput {
  vehicle: Vehicle | null
  /** The person's country for this purpose: their chapter (se = SE), or what they picked. */
  country: Country
  boardRole: BoardRole | null
}

export type IdReason = 'personal' | 'sweden' | 'board'

/**
 * WHO MUST GIVE AN ID NUMBER. The one place this is decided (Snorre may change it).
 *
 * Default, from research/portal-signup-mapping.md §3 and decisions/2026-12-21-fnr-only-snorre.md:
 * - a PERSONAL subscriber: the stiftelsesdokument and RF-1086 name them by fødselsnummer;
 * - a SWEDE: the Swedish signing route (formation/sweden-signing.md, sibling c9762) and
 *   RF-1086 for a foreign shareholder need the personnummer;
 * - a BOARD MEMBER of the new company: Brreg registers styremedlemmer by fødselsnummer
 *   or D-nummer.
 * A HOLDING subscriber gives the holding's org nr instead: the stiftelsesdokument has one
 * column, "Fødsels- eller organisasjonsnummer", and for a holding it holds the org nr. The
 * representative signs with their own BankID, so nobody has to type their number.
 *
 * Returns the reasons (empty = not needed), so the form can say why.
 */
export function nationalIdReasons(p: IdRuleInput): IdReason[] {
  const reasons: IdReason[] = []
  if (p.vehicle === 'personal') reasons.push('personal')
  if (p.country === 'SE') reasons.push('sweden')
  if (p.boardRole) reasons.push('board')
  return reasons
}

export function nationalIdRequired(p: IdRuleInput): boolean {
  return nationalIdReasons(p).length > 0
}

// ---------------------------------------------------------------- what is missing ---

export interface ConfirmationFacts {
  vehicle: Vehicle | null
  country: Country
  boardRole: BoardRole | null
  /** The holding linked to the answer, with its register number and whether it has an address. */
  holding: { orgNumber: string | null; hasAddress: boolean } | null
  hasPersonalAddress: boolean
  hasPhone: boolean
  hasNationalId: boolean
}

/**
 * What the stiftelse still needs from this person, in the order the form asks it.
 * - vehicle: always (holding or personal; "unsure" is not an answer at this step);
 * - holding: a holding subscriber needs a holding with an org nr;
 * - holdingAddress: a Brreg lookup fills it for a Norwegian holding, a Swedish AB types it;
 * - address: a personal subscriber's home address (the stiftelsesdokument "Adresse");
 * - phone: everyone (Luca's shareholder record, and the signing round);
 * - nationalId: per nationalIdRequired.
 */
export function missingFields(f: ConfirmationFacts): MissingField[] {
  const out: MissingField[] = []
  if (!f.vehicle) out.push('vehicle')
  if (f.vehicle === 'holding') {
    if (!f.holding?.orgNumber) out.push('holding')
    else if (!f.holding.hasAddress) out.push('holdingAddress')
  }
  if (f.vehicle === 'personal' && !f.hasPersonalAddress) out.push('address')
  if (!f.hasPhone) out.push('phone')
  if (nationalIdRequired(f) && !f.hasNationalId) out.push('nationalId')
  return out
}

/** Who may confirm: a yes or a maybe still in interest, and a row already committed (to fill in the rest). */
export function canConfirm(row: { phase: string; interestLevel: string | null } | null): boolean {
  if (!row) return false
  if (row.phase === 'committed') return true
  return row.phase === 'interest' && (row.interestLevel === 'yes' || row.interestLevel === 'maybe')
}

/**
 * Whether the confirmation is open for writes: the offering is `committing`. The committee
 * may LOOK at the form while the offering is still `interest` or `draft` (a preview), but a
 * preview never writes: confirming binds, so it waits for the committee to open the step.
 */
export function confirmationOpen(status: string): boolean {
  return status === 'committing'
}

export function confirmationVisible(status: string, isCommittee: boolean): boolean {
  return status === 'committing' || (isCommittee && (status === 'interest' || status === 'draft'))
}

/**
 * Whether a member may still give or change the yes/maybe/no answer. Also while `committing`:
 * the last call lets people join as well as step out (Snorre 2026-12-27).
 */
export function answerOpen(status: string): boolean {
  return status === 'interest' || status === 'committing'
}
