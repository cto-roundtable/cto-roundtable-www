// Brønnøysund Enhetsregisteret lookup for a holding company's org nr (the CTORI
// confirmation step). Public, no key: data.brreg.no/enhetsregisteret/api/enheter/<orgnr>.
// The member types 9 digits; the server looks the company up and the NAME and ADDRESS
// saved are Brreg's, never what the browser sent. Same parsing as hq
// backfill/import-ctori-subscribers.mjs. A short in-memory cache keeps a retyped number cheap.

export interface BrregCompany {
  orgNumber: string
  name: string
  orgForm: string | null
  /** Deleted, bankrupt or being wound up: not a vehicle for a new subscription. */
  defunct: boolean
  address: { street: string; postalCode: string; city: string; country: string } | null
}

const cache = new Map<string, { at: number; value: BrregCompany | null }>()
const TTL_MS = 10 * 60 * 1000

/** Brreg's JSON for one unit, to what we keep. Pure, so it is tested without the network. */
export function parseBrregUnit(orgNumber: string, j: any): BrregCompany {
  const a = j?.forretningsadresse?.adresse?.length ? j.forretningsadresse : j?.postadresse
  return {
    orgNumber,
    name: String(j?.navn ?? '').trim(),
    orgForm: j?.organisasjonsform?.kode ?? null,
    defunct: Boolean(j?.slettedato || j?.konkurs || j?.underAvvikling || j?.underTvangsavviklingEllerTvangsopplosning),
    address:
      a?.adresse?.length && a.postnummer
        ? {
            street: a.adresse.join(', '),
            postalCode: String(a.postnummer),
            city: String(a.poststed ?? ''),
            country: a.landkode || 'NO',
          }
        : null,
  }
}

/** The company, or null when Brreg does not know the number. Throws a 502 when Brreg is down. */
export async function lookupBrreg(orgNumber: string): Promise<BrregCompany | null> {
  const hit = cache.get(orgNumber)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value
  let value: BrregCompany | null
  try {
    const res = await fetch(`https://data.brreg.no/enhetsregisteret/api/enheter/${orgNumber}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    })
    if (res.status === 404 || res.status === 410) value = null
    else if (!res.ok) throw new Error(`Brreg ${res.status}`)
    else value = parseBrregUnit(orgNumber, await res.json())
  } catch (err) {
    console.error('[brreg] lookup failed', { status: (err as Error).message })
    throw createError({ statusCode: 502, message: 'invest.confirm.errors.brregDown' })
  }
  cache.set(orgNumber, { at: Date.now(), value })
  return value
}
