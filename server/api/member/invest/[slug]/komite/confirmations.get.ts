// GET /api/member/invest/:slug/komite/confirmations
// The committee's list for the confirmation step: per yes, maybe and committed row, whether
// they have confirmed, and which fields are still missing. Field names only: no ID number,
// address or phone value. current-komite only; anyone else gets the 404 of a missing offering,
// and nothing is read before the gate.
export default defineEventHandler(async (event) => {
  const { personId } = event.context.session
  const slug = getRouterParam(event, 'slug') ?? ''
  const { offering } = await requireVisibleOffering(personId, slug)
  if (!(await isDocumentCommentReader(personId))) throw createError({ statusCode: 404, message: 'Not found' })
  setHeader(event, 'Cache-Control', 'no-store')
  return {
    rows: await listConfirmations(offering.id),
    // Whether the export button is offered: only to the PII reader (Snorre), never the committee.
    canExport: isPiiReader(personId),
  }
})
