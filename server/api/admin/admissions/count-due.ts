// POST /api/admin/admissions/count-due[?dryRun=1]
// Count every admission vote (Norway's and Sweden's) whose window has passed and that nobody
// has opened since: the same count a page view triggers (finalizeDue, finalizeDueSweden), so
// the result lands without one. The daily box job calls it. Idempotent; a running vote is
// never touched, and nothing here can close one early, start one or cast a ballot.
// The answer and the audit row hold vote ids only, never a name, a count or an outcome: the
// token's owner is on the board, which sees nothing of a Sweden vote.
export default defineAdminRoute({
  POST: {
    scope: null,
    handler: async (event, _caller, audit) => {
      const q = getQuery(event)
      const dryRun = q.dryRun === '1' || q.dryRun === 'true'
      audit.summary.dryRun = dryRun
      const sweden = await finalizeDueSweden({ dryRun })
      const norway = await finalizeDue({ dryRun })
      audit.summary.sweden = sweden.length
      audit.summary.norway = norway.length
      return { dryRun, sweden, norway }
    },
  },
})
