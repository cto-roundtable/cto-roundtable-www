// GET /api/member/invest/:slug/confirmation
// The member's own confirmation step (ctori-4 formation): what we hold about them, what the
// stiftelse still needs, and whether the ID field is offered. Never an ID number: only that
// one is registered, and when (server/utils/investConfirmation.ts).
export default defineEventHandler(async (event) => {
  const { personId } = event.context.session
  const slug = getRouterParam(event, 'slug') ?? ''
  const { offering, preview } = await requireVisibleOffering(personId, slug)
  setHeader(event, 'Cache-Control', 'no-store')
  return getConfirmation(offering, personId, preview, await isCommitteeMember(personId))
})
