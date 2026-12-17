// POST /api/member/deals/:slug/comments/:id/reply {body}
// The committee replies in a comment's thread (a pin on the deck, from a member or an agent).
// The member who wrote it sees the reply as "the committee"; anyone else off the committee
// gets the 404 of a missing comment.
export default defineEventHandler(async (event) => {
  const slug = getRouterParam(event, 'slug')
  const id = getRouterParam(event, 'id')
  if (!slug || !id) throw createError({ statusCode: 400, message: 'Missing comment' })
  const viewer = await caseViewer(event.context.session.personId)
  const deal = await requireCase(viewer, slug)
  if (!viewer.isCommittee) throw createError({ statusCode: 404, message: 'Not found' })
  const body = (await readBody(event)) ?? {}
  return replyToCaseComment(viewer.personId, deal.id, id, { body: body.body })
})
