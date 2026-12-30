/**
 * What a meeting on /member/board is called.
 *
 * The list holds two kinds: styremøter, which are numbered, and årsmøter held
 * outside the portal, which are not (`board_meetings.kind`, hq migration 058).
 * An årsmøte run in the portal is a different thing and lives in
 * /member/arsmote.
 */
export type BoardMeetingKind = 'board' | 'ordinary' | 'extraordinary'

export function isGeneralMeeting(kind: BoardMeetingKind): boolean {
  return kind !== 'board'
}

export function boardMeetingName(m: { kind: BoardMeetingKind; number: number | null }): string {
  if (m.kind === 'ordinary') return 'Ordinært årsmøte'
  if (m.kind === 'extraordinary') return 'Ekstraordinært årsmøte'
  return `Styremøte nr. ${m.number}`
}

/** A styremøte has a referat. An årsmøte has a protokoll. */
export function minutesLabel(kind: BoardMeetingKind): string {
  return isGeneralMeeting(kind) ? 'Protokoll' : 'Referat'
}

/** How a signature was made, in the words the board reads. */
export function signingMethodLabel(method: string): string {
  if (method === 'bankid') return 'BankID'
  if (method === 'mobai') return 'Mobai'
  if (method === 'portal') return 'portal'
  return 'registrert manuelt'
}
