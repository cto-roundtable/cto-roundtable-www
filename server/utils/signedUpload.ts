import type { H3Event } from 'h3'

/**
 * The form a board member posts when minutes come back signed: the file, who
 * signed it and when, and with what. Shared by the styreprotokoll route and the
 * årsmøte one, so both refuse the same things.
 *
 *   file        the signed PDF
 *   signatures  JSON [{ personId, role: 'chair'|'member', signedAt: 'YYYY-MM-DD' }]
 *   method      one of SIGNING_METHODS (default 'bankid')
 *   note        optional free text
 */
const MAX_BYTES = 20 * 1024 * 1024

export const SIGNING_METHODS = ['bankid', 'mobai', 'portal', 'manual'] as const
export type SigningMethod = (typeof SIGNING_METHODS)[number]

export interface SignedUpload {
  pdf: Buffer
  filename: string
  method: SigningMethod
  signatures: { personId: string; role: 'chair' | 'member'; signedAt: string }[]
  note: string | null
}

export async function readSignedUpload(event: H3Event): Promise<SignedUpload> {
  const parts = await readMultipartFormData(event)
  if (!parts) throw createError({ statusCode: 400, message: 'Forventet en multipart-forespørsel' })

  const field = (name: string) => parts.find((p) => p.name === name && !p.filename)?.data.toString('utf8')
  const file = parts.find((p) => p.name === 'file' && p.filename)

  if (!file) throw createError({ statusCode: 400, message: 'Ingen fil lastet opp' })
  if (file.data.length > MAX_BYTES) {
    throw createError({ statusCode: 413, message: 'Filen er større enn 20 MB' })
  }

  let signatures: SignedUpload['signatures']
  try {
    signatures = JSON.parse(field('signatures') ?? '[]')
  } catch {
    throw createError({ statusCode: 400, message: 'Ugyldig signaturliste' })
  }
  if (!Array.isArray(signatures)) {
    throw createError({ statusCode: 400, message: 'Ugyldig signaturliste' })
  }
  for (const signature of signatures) {
    if (!signature?.personId || (signature.role !== 'chair' && signature.role !== 'member')) {
      throw createError({ statusCode: 422, message: 'Hver signatur trenger person og rolle' })
    }
    if (!/^\d{4}-\d{2}-\d{2}/.test(signature.signedAt ?? '')) {
      throw createError({ statusCode: 422, message: 'Hver signatur trenger en gyldig dato' })
    }
  }

  const method = (field('method') ?? 'bankid') as SigningMethod
  if (!SIGNING_METHODS.includes(method)) {
    throw createError({ statusCode: 422, message: 'Ukjent signeringsmetode' })
  }

  return {
    pdf: file.data,
    filename: file.filename ?? 'protokoll-signert.pdf',
    method,
    signatures,
    note: field('note') || null,
  }
}
