// Application-level encryption for a member's national ID number (fødselsnummer, D-nummer,
// personnummer, samordningsnummer). Snorre 2026-12-21 (decisions/2026-12-21-fnr-only-snorre.md
// in ctori-4): "make sure that it's all encrypted ... Only I can see it."
//
// - AES-256-GCM, a fresh 12-byte IV per write, the 16-byte tag stored with it:
//   ciphertext column = iv || tag || encrypted bytes.
// - The person, country and kind are the additional data (AAD), so a ciphertext copied onto
//   another person's row does not decrypt.
// - Keys come ONLY from the Cloud Run env (NUXT_PII_KEYS, from Secret Manager `ctori4-www-pii-key`,
//   infrastructure/tofu/main.tf): "1:<base64 32 bytes>[,2:<base64 32 bytes>...]". The highest
//   version encrypts; every listed version decrypts, which is the rotation path (add 2,
//   re-encrypt, then drop 1). Neon holds ciphertext only, so a box agent with DATABASE_URL
//   sees nothing it can read.
// - Who may decrypt is NUXT_PII_READER_PERSON_IDS (comma separated person ids), set in tofu,
//   not in the database: a row an agent could write must not be able to grant reading.
//   Empty = nobody. Today it is Snorre alone.
//
// Pure apart from reading the runtime config; tests pass keys in directly.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export interface PiiKeyring {
  current: number
  keys: Map<number, Buffer>
}

/** Parse "1:<b64>,2:<b64>" into a keyring, or null when nothing valid is configured. */
export function parseKeyring(raw: string | undefined | null): PiiKeyring | null {
  if (!raw) return null
  const keys = new Map<number, Buffer>()
  for (const part of raw.split(',')) {
    const m = part.trim().match(/^(\d+):([A-Za-z0-9+/=_-]+)$/)
    if (!m) continue
    const key = Buffer.from(m[2]!.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
    if (key.length !== 32) continue
    keys.set(Number(m[1]), key)
  }
  if (!keys.size) return null
  return { current: Math.max(...keys.keys()), keys }
}

export interface IdContext {
  personId: string
  country: string
  kind: string
}

function aad(c: IdContext): Buffer {
  return Buffer.from(`ctr-pii:national-id:${c.personId}:${c.country}:${c.kind}`, 'utf8')
}

export function encryptNationalId(
  ring: PiiKeyring,
  ctx: IdContext,
  plaintext: string,
): { ciphertext: Buffer; keyVersion: number } {
  const key = ring.keys.get(ring.current)!
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad(ctx))
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return { ciphertext: Buffer.concat([iv, cipher.getAuthTag(), body]), keyVersion: ring.current }
}

/** Throws when the key version is unknown or the ciphertext, tag or context does not match. */
export function decryptNationalId(ring: PiiKeyring, ctx: IdContext, ciphertext: Buffer, keyVersion: number): string {
  const key = ring.keys.get(keyVersion)
  if (!key) throw new Error(`pii: no key for version ${keyVersion}`)
  if (ciphertext.length < 29) throw new Error('pii: ciphertext too short')
  const decipher = createDecipheriv('aes-256-gcm', key, ciphertext.subarray(0, 12))
  decipher.setAAD(aad(ctx))
  decipher.setAuthTag(ciphertext.subarray(12, 28))
  return Buffer.concat([decipher.update(ciphertext.subarray(28)), decipher.final()]).toString('utf8')
}

/** The keyring from the runtime config, or null: then the ID field is not offered at all. */
export function runtimeKeyring(): PiiKeyring | null {
  return parseKeyring(useRuntimeConfig().piiKeys as string)
}

export function parseReaders(raw: string | undefined | null): string[] {
  return String(raw ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[0-9a-f-]{36}$/.test(s))
}

/** Whether this person may decrypt national IDs (Snorre only, from the Cloud Run env). */
export function isPiiReader(personId: string, raw = useRuntimeConfig().piiReaderPersonIds as string): boolean {
  return parseReaders(raw).includes(String(personId).toLowerCase())
}

/** The last two digits, said back once right after the member typed the number. Never stored. */
export function lastDigits(value: string): string {
  return value.slice(-2)
}
