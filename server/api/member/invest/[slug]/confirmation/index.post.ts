// POST /api/member/invest/:slug/confirmation
// Save the missing fields and, with { confirm: true }, bind: phase committed, the final
// amount and vehicle. { decline: true } steps out (only before confirming). Only the
// caller's own row, only while the offering is `committing`. A national ID number in the
// body is checksum-validated and encrypted before it is written; the answer says back its
// last two digits once (savedIdEnding), and never again.
export default defineEventHandler(async (event) => {
  const { personId } = event.context.session
  const slug = getRouterParam(event, 'slug') ?? ''
  const { offering, preview } = await requireVisibleOffering(personId, slug)
  setHeader(event, 'Cache-Control', 'no-store')
  return saveConfirmation(offering, personId, await readBody(event), {
    ip: getRequestIP(event, { xForwardedFor: true }) ?? null,
    preview,
    isCommittee: await isCommitteeMember(personId),
  })
})
