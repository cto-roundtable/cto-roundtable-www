// POST /api/member/deals/:slug/doc/:key/comments {kind, body, slide?, target?}
// A comment pinned on the current version of a case document: on a page (`slide`: page-N)
// and a point of it (`target.point`, % of the page), or on the document as a whole. Input
// on the case like any other comment: the committee sees it with the name, nobody else.
export default defineEventHandler(async (event) => {
  const slug = getRouterParam(event, 'slug')
  const key = getRouterParam(event, 'key')
  if (!slug || !key) throw createError({ statusCode: 400, message: 'Missing document' })
  const viewer = await caseViewer(event.context.session.personId)
  const { deal, doc } = await requireCaseDocument(viewer, slug, key)
  const body = (await readBody(event)) ?? {}
  return addCaseDocumentComment(viewer.personId, deal.id, doc, {
    kind: body.kind,
    body: body.body,
    slide: body.slide,
    target: body.target,
    visibility: body.visibility,
  })
})
