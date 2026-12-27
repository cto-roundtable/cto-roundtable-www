// Sweden admission votes (roundtable-sweden, Snorre 2026-11-22): the pure rules in
// server/utils/swedenAdmissionRules.ts, the separate switch, and the wall between the
// Sweden and Norway code. Norway's own rule stays pinned in admission.test.ts.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { ADMISSION_ROSTER_GROUP, ADMISSION_RULES, joinRequestStatusAfter } from '../../server/utils/admissionRules.ts'
import { admissionAccess } from '../../server/utils/admissionsFlag.ts'
import {
  countSwedenAdmission,
  liveCountVisible,
  NOTE_MAX,
  notesVisible,
  outsiderView,
  parseBallotNote,
  quorumReached,
  rosterTurnout,
  runningCount,
  SWEDEN_ADMISSION_GROUP,
  SWEDEN_ADMISSION_RULES,
  SWEDEN_QUORUM,
  swedenJoinRequestStatusAfter,
  swedenVoteAccess,
} from '../../server/utils/swedenAdmissionRules.ts'
import type { MeetingChoice } from '../../server/utils/voteRules.ts'

const roster = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`)
const ballots = (yes: number, no: number, blank: number): MeetingChoice[] => [
  ...Array(yes).fill('yes'),
  ...Array(no).fill('no'),
  ...Array(blank).fill('blank'),
]
function run(yes: number, no: number, blank: number, size = 6) {
  const r = roster(Math.max(size, yes + no + blank))
  const b = ballots(yes, no, blank)
  return countSwedenAdmission(r, r.slice(0, b.length), b)
}

describe('the rule', () => {
  test('is at least 2/3 of votes cast, blank not cast, secret, no tie', () => {
    assert.equal(SWEDEN_ADMISSION_RULES.preset, 'two_thirds')
    assert.equal(SWEDEN_ADMISSION_RULES.threshold, '2/3')
    assert.equal(SWEDEN_ADMISSION_RULES.strict, false)
    assert.equal(SWEDEN_ADMISSION_RULES.base, 'yes+no')
    assert.equal(SWEDEN_ADMISSION_RULES.ballot, 'secret')
    assert.equal(SWEDEN_ADMISSION_RULES.tie, 'fails')
  })
  test('is for roundtable-sweden, and Norway keeps its own group and majority', () => {
    assert.equal(SWEDEN_ADMISSION_GROUP, 'roundtable-sweden')
    assert.notEqual(SWEDEN_ADMISSION_GROUP, ADMISSION_ROSTER_GROUP)
    assert.equal(ADMISSION_ROSTER_GROUP, 'cto-roundtable')
    assert.equal(ADMISSION_RULES.preset, 'majority')
  })
})

describe('counting, with the six founding voters (Snorre 2026-12-04: no minimum turnout, 2/3 of yes + no)', () => {
  // [yes, no, blank, outcome, needed]; 'no_votes' = no decision (nobody voted yes or no)
  const cases: [number, number, number, string, number | null][] = [
    [6, 0, 0, 'passed', 4],
    [4, 2, 0, 'passed', 4], // exactly 2/3 passes ("at least")
    [3, 2, 1, 'failed', 4], // 60 %
    [4, 1, 1, 'passed', 4],
    [2, 1, 3, 'passed', 2], // blanks are not cast for the 2/3
    [2, 2, 0, 'failed', 3], // equal is not a tie here, it is below 2/3
    [3, 3, 0, 'failed', 4],
    [0, 6, 0, 'failed', 4],
    // Snorre 2026-12-04: "if only one say yes, that is 100% yes". Few ballots still decide.
    [1, 0, 0, 'passed', 1],
    [1, 0, 2, 'passed', 1],
    [2, 0, 0, 'passed', 2],
    [2, 1, 0, 'passed', 2],
    [1, 1, 0, 'failed', 2],
    [0, 1, 0, 'failed', 1],
    // Nobody voted yes or no: no decision, the application stays pending.
    [0, 0, 6, 'no_votes', null],
    [0, 0, 1, 'no_votes', null],
    [0, 0, 0, 'no_votes', null],
  ]
  for (const [yes, no, blank, outcome, needed] of cases) {
    test(`${yes} yes, ${no} no, ${blank} blank: ${outcome}`, () => {
      const { counts, decision, turnout, quorumMet } = run(yes, no, blank)
      assert.deepEqual([counts.yes, counts.no, counts.blank], [yes, no, blank])
      assert.equal(decision.outcome, outcome)
      assert.equal(decision.needed, needed)
      assert.equal(turnout, yes + no + blank)
      assert.equal(quorumMet, yes + no + blank >= 1)
    })
  }
  test('there is no minimum turnout: one ballot is enough', () => {
    assert.equal(SWEDEN_QUORUM, 1)
    assert.equal(quorumReached(0), false)
    assert.equal(quorumReached(1), true)
    assert.equal(quorumReached(6), true)
  })
  test('two-thirds, not 66 %: 33 yes and 17 no (66.0 %) fails, 34 and 17 passes', () => {
    assert.equal(run(33, 17, 0, 50).decision.outcome, 'failed')
    assert.equal(run(34, 17, 0, 51).decision.outcome, 'passed')
  })
  test('never a tie; whenever anyone voted yes or no, passes exactly at 2/3 of yes + no, up to 60', () => {
    for (let yes = 0; yes <= 30; yes++)
      for (let no = 0; no <= 30; no++)
        for (const blank of [0, 1, 4]) {
          const { decision } = run(yes, no, blank, 70)
          assert.notEqual(decision.outcome, 'tie')
          const decides = yes + no > 0
          if (!decides) assert.equal(decision.outcome, 'no_votes', `${yes}/${no}/${blank}`)
          else assert.equal(decision.outcome === 'passed', 3 * yes >= 2 * (yes + no), `${yes}/${no}/${blank}`)
        }
  })
  test('a mismatch between receipts and choices is refused, not guessed', () => {
    assert.throws(() => countSwedenAdmission(roster(6), ['p0', 'p1'], ballots(1, 0, 0)))
  })
})

describe('the application after a Sweden vote', () => {
  test('passed is accepted, failed is rejected, no decision stays pending', () => {
    assert.equal(swedenJoinRequestStatusAfter('passed'), 'accepted')
    assert.equal(swedenJoinRequestStatusAfter('failed'), 'rejected')
    assert.equal(swedenJoinRequestStatusAfter('no_votes'), 'pending')
  })
  test('end to end: one yes is accepted, only blanks stay pending', () => {
    assert.equal(swedenJoinRequestStatusAfter(run(1, 0, 0).decision.outcome), 'accepted')
    assert.equal(swedenJoinRequestStatusAfter(run(0, 0, 3).decision.outcome), 'pending')
    assert.equal(swedenJoinRequestStatusAfter(run(3, 0, 1).decision.outcome), 'accepted')
    assert.equal(swedenJoinRequestStatusAfter(run(1, 2, 1).decision.outcome), 'rejected')
  })
  test("Norway's rule is unchanged: no votes there still rejects", () => {
    assert.equal(joinRequestStatusAfter('no_votes', null), 'rejected')
  })
  test("the Sweden close uses the Sweden mapping, never Norway's", () => {
    const src = readFileSync('server/utils/swedenAdmission.ts', 'utf8')
    assert.match(src, /swedenJoinRequestStatusAfter\(decision\.outcome\)/)
    assert.doesNotMatch(src, /[^n]joinRequestStatusAfter\(/)
  })
  test('the page texts claim no minimum turnout, and say one yes is enough', () => {
    for (const lang of ['nb', 'en', 'sv']) {
      const t = JSON.parse(readFileSync(`i18n/locales/${lang}.json`, 'utf8')).swedenAdmission
      for (const text of [t.start.rule, t.vote.how, t.result.noDecision])
        assert.doesNotMatch(text, /\b(at least|minst) \d+ (must|må|måste)/i, lang)
      assert.doesNotMatch(t.result.noDecision, /\{n\}/, lang)
      for (const text of [t.start.rule, t.vote.how]) assert.match(text, /\b(one yes|ett ja)\b/i, lang)
    }
  })
})

describe('the note', () => {
  test('none, empty or whitespace is no note', () => {
    for (const v of [undefined, null, '', '   ', '\n\t']) assert.deepEqual(parseBallotNote(v), { ok: true, note: null })
  })
  test('trimmed, and kept as written', () => {
    assert.deepEqual(parseBallotNote('  Strong CTO, met him at Epicenter.  '), {
      ok: true,
      note: 'Strong CTO, met him at Epicenter.',
    })
    assert.deepEqual(parseBallotNote('x'.repeat(NOTE_MAX)), { ok: true, note: 'x'.repeat(NOTE_MAX) })
  })
  test('too long or not text is refused, never cut', () => {
    assert.equal(NOTE_MAX, 2000)
    assert.equal(parseBallotNote('x'.repeat(NOTE_MAX + 1)).ok, false)
    for (const v of [42, true, {}, ['a']]) assert.equal(parseBallotNote(v).ok, false, JSON.stringify(v))
  })
  test('only a manager reads notes, and only once the vote is closed', () => {
    assert.equal(notesVisible({ isManager: true }, 'closed'), true)
    for (const s of ['open', 'due', 'cancelled'] as const) assert.equal(notesVisible({ isManager: true }, s), false, s)
    for (const s of ['open', 'due', 'closed', 'cancelled'] as const)
      assert.equal(notesVisible({ isManager: false }, s), false, s)
  })
})

describe('the Sweden switch', () => {
  test('nuxt.config reads it from its own env var, with no default', () => {
    const cfg = readFileSync('nuxt.config.ts', 'utf8')
    assert.match(cfg, /admissionsSwedenEnabled: process\.env\.NUXT_ADMISSIONS_SWEDEN_ENABLED \|\| ''/)
    assert.match(cfg, /admissionsEnabled: process\.env\.NUXT_ADMISSIONS_ENABLED \|\| ''/)
  })
  test('the policy: off, a manager may read and manage, never start or vote; others 404', () => {
    // requireSwedenAdmissions(isManager, action) is admissionAccess with a manager for styret.
    assert.equal(admissionAccess(false, true, 'read'), 200)
    assert.equal(admissionAccess(false, true, 'manage'), 200)
    assert.equal(admissionAccess(false, true, 'act'), 409)
    for (const a of ['read', 'act', 'manage'] as const) assert.equal(admissionAccess(false, false, a), 404)
  })
  test('each flag reads only its own config key', () => {
    const src = readFileSync('server/utils/admissionsFlag.ts', 'utf8')
    const sweden = src.slice(src.indexOf('export function swedenAdmissionsEnabled'))
    const norway = src.slice(
      src.indexOf('export function admissionsEnabled'),
      src.indexOf('export type AdmissionAction'),
    )
    assert.match(sweden, /useRuntimeConfig\(\)\.admissionsSwedenEnabled/)
    assert.doesNotMatch(norway, /Sweden/)
  })
})

describe('the wall between Sweden and Norway', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]))
  const sweden = files('server/api/member/sweden/admission')
  const norway = files('server/api/member/admission')
  test('there are routes on both sides', () => assert.ok(sweden.length >= 6 && norway.length >= 8))
  for (const r of sweden) {
    test(`${r} asks Sweden's gate, never Norway's`, () => {
      const src = readFileSync(r, 'utf8')
      assert.match(src, /requireSwedenAdmissions\(v\.isManager, '(read|act|manage)'\)/)
      assert.doesNotMatch(src, /requireAdmissions\(|admissionViewer\(/)
      if (/votes\.post|ballot\.post/.test(r)) assert.match(src, /requireSwedenAdmissions\(v\.isManager, 'act'\)/)
    })
  }
  for (const r of norway) {
    test(`${r} never asks Sweden's gate`, () => {
      assert.doesNotMatch(readFileSync(r, 'utf8'), /Sweden/)
    })
  }
  test('every admission_votes query in each util is scoped to its own roster group', () => {
    for (const [file, scope] of [
      ['server/utils/admission.ts', /roster_group = \$\{ADMISSION_ROSTER_GROUP\}/],
      ['server/utils/swedenAdmission.ts', /roster_group = \$\{GROUP\}/],
    ] as const) {
      const src = readFileSync(file, 'utf8')
      // Each SQL template that reads or changes admission_votes (not an INSERT, not a
      // subquery that only checks a row by id) names the roster group.
      const templates = src
        .split('sql`')
        .slice(1)
        .map((s) => s.slice(0, s.indexOf('`')))
      const touching = templates.filter(
        (q) => /(FROM|UPDATE|JOIN) admission_votes/.test(q) && !/INSERT INTO admission_votes/.test(q),
      )
      assert.ok(touching.length >= 6, `${file}: ${touching.length}`)
      for (const q of touching) {
        if (/^\s*UPDATE join_requests/.test(q)) continue // follows a vote this file already scoped
        assert.match(q, scope, `${file}:\n${q}`)
      }
    }
  })
  test('the Sweden ballot writes its note; Norway never does', () => {
    assert.match(
      readFileSync('server/utils/swedenAdmission.ts', 'utf8'),
      /INSERT INTO admission_secret_ballots \(vote_id, choice, note\)/,
    )
    assert.match(
      readFileSync('server/utils/admission.ts', 'utf8'),
      /INSERT INTO admission_secret_ballots \(vote_id, choice\) VALUES/,
    )
  })
})

describe('a Stockholm member off the roster (Snorre 2026-12-15: Niklas got "Page not found")', () => {
  const who = (o: Partial<{ onRoster: boolean; isManager: boolean; isMember: boolean; isVoter: boolean }>) =>
    swedenVoteAccess({ onRoster: false, isManager: false, isMember: false, isVoter: false, ...o })

  test('the roster and the managers see it all; a member or voter off it the outsider view; anyone else nothing', () => {
    assert.equal(who({ onRoster: true }), 'full')
    assert.equal(who({ isManager: true }), 'full')
    assert.equal(who({ onRoster: true, isMember: true }), 'full')
    assert.equal(who({ isMember: true }), 'outsider')
    assert.equal(who({ isVoter: true }), 'outsider')
    assert.equal(who({}), 'none')
  })

  // The full view as getSwedenVote builds it for the roster, with everything a member off
  // it must not get: the managers' note, the applicant, the counts, the notes.
  const full = {
    id: 'v1',
    candidateName: 'Nils Example',
    state: 'closed' as const,
    openedAt: '2026-12-10T09:00:00Z',
    closesAt: '2026-12-17T09:00:00Z',
    closedAt: '2026-12-17T09:00:00Z',
    onRoster: true,
    hasVoted: true,
    turnout: { voted: 3, roster: 6 },
    result: { yes: 2, no: 1, blank: 0, outcome: 'passed', needed: 2, quorum: 1 },
    candidate: { name: 'Nils Example', linkedin: 'https://x', org: 'Org', roleTitle: 'CTO', whyJoin: 'secret why' },
    managerNote: 'SECRET MANAGER NOTE',
    openedBy: 'Snorre',
    cancelledAt: null,
    manager: { closedBy: 'Snorre', joinStatus: 'accepted', notes: [{ choice: 'no', note: 'SECRET NOTE' }] },
  }

  test('the outsider view is the name, state, window and turnout, and nothing else', () => {
    const view = outsiderView(full)
    assert.deepEqual(Object.keys(view).sort(), [
      'candidateName',
      'closedAt',
      'closesAt',
      'hasVoted',
      'id',
      'limited',
      'onRoster',
      'openedAt',
      'result',
      'state',
      'turnout',
    ])
    assert.deepEqual(view, {
      id: 'v1',
      candidateName: 'Nils Example',
      state: 'closed',
      openedAt: '2026-12-10T09:00:00Z',
      closesAt: '2026-12-17T09:00:00Z',
      closedAt: '2026-12-17T09:00:00Z',
      onRoster: false,
      hasVoted: false,
      turnout: { voted: 3, roster: 6 },
      result: null,
      limited: true,
    })
    const text = JSON.stringify(view)
    for (const secret of ['SECRET MANAGER NOTE', 'SECRET NOTE', 'secret why', 'linkedin', 'Snorre', 'passed'])
      assert.ok(!text.includes(secret), secret)
  })

  test('getSwedenVote returns the outsider view before it reads the candidate or a note', () => {
    const src = readFileSync('server/utils/swedenAdmission.ts', 'utf8')
    const body = src.slice(src.indexOf('export async function getSwedenVote'))
    const outsider = body.indexOf("if (access === 'outsider') return outsiderView(")
    assert.ok(outsider > 0, 'getSwedenVote has the outsider return')
    assert.ok(body.indexOf("access === 'none'") < outsider, 'the 404 comes first')
    for (const later of ['candidateFields(', 'board_note', 'notesOf(']) {
      assert.ok(body.indexOf(later) > outsider, `${later} is read only after the outsider return`)
    }
    // The list maps every row it does not show in full through the outsider view, too.
    const list = src.slice(src.indexOf('export async function listSwedenVotes'), src.indexOf('async function notesOf'))
    assert.match(list, /access === 'full' \? full : outsiderView\(full\)/)
  })

  test('Stockholm membership comes from the session chapters, not from the request', () => {
    const src = readFileSync('server/utils/swedenAdmission.ts', 'utf8')
    assert.match(src, /const chapters: string\[\] = event\.context\.chapters \?\? \[\]/)
    assert.match(src, /isMember: chapters\.includes\('se'\)/)
  })

  test('the page text says who votes and that joining an evening gives a vote, in every language', () => {
    const want: Record<string, RegExp[]> = {
      en: [/first evening/, /gets a vote from then on/],
      nb: [/første kvelden/, /får stemme fra da av/],
      sv: [/första kvällen/, /får rösta från och med då/],
    }
    for (const [lang, patterns] of Object.entries(want)) {
      const t = JSON.parse(readFileSync(`i18n/locales/${lang}.json`, 'utf8')).swedenAdmission
      for (const p of patterns) assert.match(t.vote.notOnRoster, p, lang)
      assert.ok(t.votes.notYours, `${lang} votes.notYours`)
    }
  })
})

describe('who has voted, for the managers (Snorre 2026-12-16: chase the ones who have not)', () => {
  const roster = [
    { person_id: 'g', name: 'Gerard' },
    { person_id: 'i', name: 'Iman' },
    { person_id: 'j', name: 'Johan' },
    { person_id: 's', name: 'Snorre' },
  ]
  const slackRef = 'https://cto-round-table.slack.com/archives/C0BCDGUQUHK/p1796906015014279'

  test('lists the whole roster in its order, voted or not, with when and how', () => {
    const t = rosterTurnout(roster, [
      { personId: 'j', at: '2026-12-15T20:09:55Z', via: 'slack', mark: 'reaction', ref: slackRef },
      { personId: 'i', at: '2026-12-16T09:24:37Z', via: 'portal', mark: null, ref: null },
    ])
    assert.deepEqual(
      t.rows.map((r) => [r.name, r.voted, r.via]),
      [
        ['Gerard', false, null],
        ['Iman', true, 'portal'],
        ['Johan', true, 'slack'],
        ['Snorre', false, null],
      ],
    )
    assert.equal(t.voted, 2)
    assert.equal(t.notVoted, 2)
    const johan = t.rows.find((r) => r.name === 'Johan')!
    assert.equal(johan.mark, 'reaction')
    assert.equal(johan.ref, slackRef)
    assert.equal(johan.at, '2026-12-15T20:09:55Z')
  })

  test('a receipt written before hq 055 shows as voted, with how unknown', () => {
    const t = rosterTurnout(roster, [{ personId: 's', at: '2026-12-16T09:46:22Z', via: null, mark: null, ref: null }])
    const s = t.rows.find((r) => r.name === 'Snorre')!
    assert.equal(s.voted, true)
    assert.equal(s.via, null)
  })

  test('a portal ballot never carries a Slack link, and a receipt off the roster is ignored', () => {
    const t = rosterTurnout(roster, [
      { personId: 'g', at: 'x', via: 'portal', mark: 'reaction', ref: slackRef },
      { personId: 'stranger', at: 'x', via: 'slack', mark: 'reply', ref: slackRef },
    ])
    const g = t.rows.find((r) => r.name === 'Gerard')!
    assert.equal(g.ref, null)
    assert.equal(g.mark, null)
    assert.equal(t.rows.length, 4)
    assert.equal(t.voted, 1)
  })

  test('carries no choice: the row has no field that could hold one', () => {
    const t = rosterTurnout(roster, [{ personId: 'j', at: 'x', via: 'slack', mark: 'reaction', ref: slackRef }])
    assert.deepEqual(Object.keys(t.rows[0]).sort(), ['at', 'mark', 'name', 'personId', 'ref', 'via', 'voted'])
  })

  test('the vote page reads receipts and sources for it, never admission_secret_ballots', () => {
    const src = readFileSync('server/utils/swedenAdmission.ts', 'utf8')
    const fn = src.slice(
      src.indexOf('async function receiptSources'),
      src.indexOf('\n}\n', src.indexOf('async function receiptSources')),
    )
    assert.ok(fn.length > 50, 'receiptSources exists')
    assert.ok(!fn.includes('admission_secret_ballots'), 'receiptSources must not read the choices')
    assert.match(fn, /admission_ballot_sources/)
  })
})

describe('the running count, for the managers (Snorre 2026-12-16: "i want to see the running yes and nos")', () => {
  test('only a manager, and only while the vote is open', () => {
    assert.equal(liveCountVisible({ isManager: true }, 'open'), true)
    // Closed: the stored result shows to everyone on the roster instead. Cancelled: nothing.
    for (const s of ['due', 'closed', 'cancelled'] as const)
      assert.equal(liveCountVisible({ isManager: true }, s), false, s)
    for (const s of ['open', 'due', 'closed', 'cancelled'] as const)
      assert.equal(liveCountVisible({ isManager: false }, s), false, s)
  })

  test('the notes stay closed-only: the live count does not open them', () => {
    assert.equal(notesVisible({ isManager: true }, 'open'), false)
  })

  test('counts as the close would, and says what it would decide now', () => {
    const r = roster(6)
    // Three of six in.
    const live = runningCount(r, r.slice(0, 3), ballots(2, 1, 0))
    assert.deepEqual(live, { yes: 2, no: 1, blank: 0, ifClosedNow: 'passed', needed: 2 })
    const closed = countSwedenAdmission(r, r.slice(0, 3), ballots(2, 1, 0))
    assert.deepEqual([live.yes, live.no, live.blank], [closed.counts.yes, closed.counts.no, closed.counts.blank])
    assert.equal(live.ifClosedNow, closed.decision.outcome)
  })

  test('a failing count, and one with nothing to decide yet', () => {
    const r = roster(6)
    assert.deepEqual(runningCount(r, r.slice(0, 3), ballots(1, 2, 0)), {
      yes: 1,
      no: 2,
      blank: 0,
      ifClosedNow: 'failed',
      needed: 2,
    })
    assert.deepEqual(runningCount(r, [], []), { yes: 0, no: 0, blank: 0, ifClosedNow: 'no_votes', needed: null })
    assert.deepEqual(runningCount(r, r.slice(0, 2), ballots(0, 0, 2)), {
      yes: 0,
      no: 0,
      blank: 2,
      ifClosedNow: 'no_votes',
      needed: null,
    })
  })

  test('the server gives it to the managers only, from the same tables the close counts', () => {
    const src = readFileSync('server/utils/swedenAdmission.ts', 'utf8')
    // It sits inside the managers-only block of getSwedenVote, behind liveCountVisible.
    const manager = src.slice(src.indexOf('manager: v.isManager'))
    assert.match(manager, /live: liveCountVisible\(v, base\.state\) \? await runningCountOf\(vote\) : null/)
    // The outsider view and the list never carry it.
    assert.doesNotMatch(src.slice(0, src.indexOf('export async function getSwedenVote')), /runningCountOf\(vote\)/)
  })
})

describe('votes past their window count without a page view (Nils, closed 2026-12-17, uncounted for 10 days)', () => {
  const route = readFileSync('server/api/admin/admissions/count-due.ts', 'utf8')
  test('the route counts both sides through their own finalize, and can do nothing else to a vote', () => {
    assert.match(route, /await finalizeDueSweden\(\{ dryRun \}\)/)
    assert.match(route, /await finalizeDue\(\{ dryRun \}\)/)
    assert.doesNotMatch(route, /sql`|closeSwedenVoteNow|closeVoteNow|useDatabase/)
  })
  test('each finalize takes only votes whose window has passed, and a dry run counts nothing', () => {
    for (const [file, fn, close] of [
      ['server/utils/admission.ts', 'finalizeDue', 'closeVote('],
      ['server/utils/swedenAdmission.ts', 'finalizeDueSweden', 'closeSwedenVote('],
    ] as const) {
      const src = readFileSync(file, 'utf8')
      const from = src.indexOf(`export async function ${fn}(`)
      const body = src.slice(from, src.indexOf('\n}\n', from))
      assert.match(body, /closed_at IS NULL AND cancelled_at IS NULL AND closes_at <= NOW\(\)/, file)
      assert.ok(
        body.indexOf('if (dryRun) return') > 0 && body.indexOf('if (dryRun) return') < body.indexOf(close),
        file,
      )
    }
  })
})
