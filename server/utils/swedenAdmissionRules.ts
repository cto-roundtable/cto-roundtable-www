/**
 * The rules of a Sweden admission vote (roundtable-sweden), as pure functions: no
 * database, no Nuxt, so they run under `node --test` (tests/unit/sweden-admission.test.ts).
 *
 * Snorre 2026-11-22, for Sweden only (Norway's § 4.1 vote, admissionRules.ts, is untouched):
 *   voters     an explicit list (admission_roles, hq 051): the founding members at the
 *              first Stockholm evening, 2026-11-17. Not "every member".
 *   managers   Snorre and Oliver (admission_roles 'manager'): they start a vote, close or
 *              cancel it, and are the only ones who read the notes.
 *   threshold  at least two-thirds yes: yes / (yes + no) >= 2/3 of the votes cast, blank
 *              not cast. voteRules preset 'two_thirds', so there is no tie and no lot.
 *   note       every ballot may carry a free-text note, stored on the anonymous half.
 * Snorre 2026-12-01 (the five open questions of www #114, "all recommended"), as changed
 * by Snorre 2026-12-04 ("if only one say yes, that is 100% yes, so he gets something at
 * least"):
 *   quorum     none beyond one ballot (SWEDEN_QUORUM = 1): the 2/3 is of the yes and no
 *              that were cast, however few. One yes and no no passes. (12-01 had 4.)
 *   no decision (nobody voted yes or no: only blanks, or nobody at all) leaves the application
 *              PENDING: it is not rejected, and the managers can start a new vote on it.
 *              Stored as result 'no_votes' (hq 050's CHECK), with the counts beside it.
 *
 * The counting is voteRules.ts (the årsmøte's) and admissionRules.ts's window and
 * application rules, reused, not copied.
 */
import { countSecretItem, type Decision, decide, type MeetingChoice, type Outcome, rulesFor } from './voteRules.ts'

/** The chapter group this is for. Never 'cto-roundtable': that stays § 4.1 (admission.ts). */
export const SWEDEN_ADMISSION_GROUP = 'roundtable-sweden'

/** At least 2/3 of yes + no, blank not cast, secret ballot. A 2/3 rule cannot tie. */
export const SWEDEN_ADMISSION_RULES = rulesFor('two_thirds', 'yes+no', 'secret')

/**
 * A vote decides only when at least this many ballots were cast (yes, no or blank).
 * 1 since Snorre 2026-12-04: no minimum turnout, one yes alone is 100 % yes.
 */
export const SWEDEN_QUORUM = 1

/** The longest note a ballot may carry (hq 051 CHECK). */
export const NOTE_MAX = 2000

/**
 * A ballot's note: trimmed, empty is none. Too long is refused, never cut, so a voter
 * never has a note stored that is not the one they wrote.
 */
export function parseBallotNote(raw: unknown): { ok: true; note: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, note: null }
  if (typeof raw !== 'string') return { ok: false, error: 'note must be text' }
  const note = raw.trim()
  if (!note) return { ok: true, note: null }
  if (note.length > NOTE_MAX) return { ok: false, error: `The note is longer than ${NOTE_MAX} characters` }
  return { ok: true, note }
}

/**
 * Count a Sweden admission vote. `receiptIds` are who voted, `choices` the anonymous
 * ballots; a mismatch between the two is refused by countSecretItem.
 */
export function countSwedenAdmission(rosterIds: string[], receiptIds: string[], choices: MeetingChoice[]) {
  const { counts } = countSecretItem(rosterIds, [], receiptIds, choices)
  const turnout = receiptIds.length
  const quorumMet = quorumReached(turnout)
  const decided = decide(counts, SWEDEN_ADMISSION_RULES)
  // Below the quorum nothing is decided, whatever the yes and no say.
  const decision: Decision = quorumMet ? decided : { outcome: 'no_votes', base: decided.base, needed: null }
  return { counts, decision, turnout, rosterSize: rosterIds.length, quorumMet }
}

/** Whether enough ballots were cast (yes, no or blank) for the vote to decide. */
export function quorumReached(ballotsCast: number): boolean {
  return ballotsCast >= SWEDEN_QUORUM
}

/**
 * What the application becomes once a Sweden vote is counted: passed -> accepted,
 * failed -> rejected, no decision -> it stays pending (Snorre 2026-12-01). Norway's
 * joinRequestStatusAfter (admissionRules.ts) rejects on no votes and is not changed.
 */
export function swedenJoinRequestStatusAfter(outcome: Outcome): 'accepted' | 'rejected' | 'pending' {
  if (outcome === 'passed') return 'accepted'
  if (outcome === 'failed') return 'rejected'
  return 'pending'
}

/**
 * Who reads the notes, and when: a manager, once the vote is closed. Not while it runs:
 * a note is free text that can name its writer, and with the who-voted list beside it a
 * running note would say who wrote what. Never another voter.
 */
export function notesVisible(viewer: { isManager: boolean }, state: 'open' | 'due' | 'closed' | 'cancelled'): boolean {
  return viewer.isManager && state === 'closed'
}

/**
 * Who sees the running count (yes, no, blank) while a vote is open: the managers only
 * (Snorre 2026-12-16: "Yes i want to see the running yes and nos please"), to know where
 * it stands and whom to chase. Voters and outsiders see no numbers until it is closed.
 * Once closed, everyone on the roster sees the stored result, so this is open-only.
 *
 * What it costs: with a handful of voters, the count next to the who-voted list lets a
 * manager who looks between two ballots tell how the second one voted. Put to Snorre in
 * the PR that added it (2026-12-16). Norway's admission vote and the deal votes are not changed by this.
 */
export function liveCountVisible(
  viewer: { isManager: boolean },
  state: 'open' | 'due' | 'closed' | 'cancelled',
): boolean {
  return viewer.isManager && state === 'open'
}

/**
 * The running count of an open vote, and what it would decide if it closed now (the same
 * count closeSwedenVote stores). `needed` is the yes it takes at today's yes + no.
 */
export function runningCount(rosterIds: string[], receiptIds: string[], choices: MeetingChoice[]) {
  const { counts, decision } = countSwedenAdmission(rosterIds, receiptIds, choices)
  return {
    yes: counts.yes,
    no: counts.no,
    blank: counts.blank,
    ifClosedNow: decision.outcome,
    needed: decision.outcome === 'no_votes' ? null : decision.needed,
  }
}

/**
 * How much of one Sweden vote a viewer sees (Snorre 2026-12-15, after Niklas, a Stockholm
 * member who was not at the first evening, got "Page not found" on the vote and asked if
 * it had closed):
 *   full     on the vote's frozen roster, or a manager: everything the page shows.
 *   outsider an active member of the Stockholm chapter, or on Sweden's voter list, but not
 *            on this vote's roster: who it is about, its state and window and how many
 *            have voted, and why they have no ballot. Nothing the managers wrote, nothing
 *            the applicant wrote, no counts, no notes (outsiderView).
 *   none     anyone else: the 404 of a vote that does not exist.
 */
export type SwedenVoteAccess = 'full' | 'outsider' | 'none'

export function swedenVoteAccess(viewer: {
  onRoster: boolean
  isManager: boolean
  isMember: boolean
  isVoter: boolean
}): SwedenVoteAccess {
  if (viewer.onRoster || viewer.isManager) return 'full'
  if (viewer.isMember || viewer.isVoter) return 'outsider'
  return 'none'
}

/**
 * The outsider's view of a vote: picked field by field (never spread), so a field added to
 * the full view later does not reach them by accident.
 */
export function outsiderView(full: {
  id: string
  candidateName: string
  state: 'open' | 'due' | 'closed' | 'cancelled'
  openedAt: string
  closesAt: string
  closedAt: string | null
  turnout: { voted: number; roster: number }
}) {
  return {
    id: full.id,
    candidateName: full.candidateName,
    state: full.state,
    openedAt: full.openedAt,
    closesAt: full.closesAt,
    closedAt: full.closedAt,
    onRoster: false as const,
    hasVoted: false as const,
    turnout: { voted: full.turnout.voted, roster: full.turnout.roster },
    result: null,
    limited: true as const,
  }
}

/** How a ballot came in (hq 055 admission_ballot_sources). null: written before 055, or not recorded. */
export type BallotVia = 'portal' | 'slack'

export interface ReceiptSource {
  personId: string
  /** when the receipt was written */
  at: string
  via: BallotVia | null
  /** for a Slack ballot: a reaction on the vote post, or a thread reply that is just the mark */
  mark: 'reaction' | 'reply' | null
  /** for a Slack ballot: the permalink to the post or the reply */
  ref: string | null
}

export interface RosterTurnoutRow {
  personId: string
  name: string
  voted: boolean
  at: string | null
  via: BallotVia | null
  mark: 'reaction' | 'reply' | null
  ref: string | null
}

/**
 * Who on the frozen roster has voted, when and how (portal or a Slack mark, with its link),
 * for the managers, so they can chase the ones who have not (Snorre 2026-12-16). Never the
 * choice: it is built from the receipts, the named half, and nothing here can reach the
 * secret ballots. Roster order (by name). A receipt from someone not on the roster cannot
 * exist (the cast checks it) and is ignored rather than shown.
 */
export function rosterTurnout(
  roster: { person_id: string; name: string }[],
  receipts: ReceiptSource[],
): { rows: RosterTurnoutRow[]; voted: number; notVoted: number } {
  const byPerson = new Map(receipts.map((r) => [r.personId, r]))
  const rows = roster.map((p) => {
    const r = byPerson.get(p.person_id)
    return {
      personId: p.person_id,
      name: p.name,
      voted: Boolean(r),
      at: r?.at ?? null,
      via: r?.via ?? null,
      mark: r?.via === 'slack' ? (r.mark ?? null) : null,
      ref: r?.via === 'slack' ? (r.ref ?? null) : null,
    }
  })
  const voted = rows.filter((r) => r.voted).length
  return { rows, voted, notVoted: rows.length - voted }
}
