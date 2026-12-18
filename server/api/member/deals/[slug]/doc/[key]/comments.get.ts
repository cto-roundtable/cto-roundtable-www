// GET /api/member/deals/:slug/doc/:key/comments
// A case document's commentable view (the deck): the current version, and the threads on
// it this viewer may see (server/utils/caseDeckRules.ts). The case check, then the material,
// then the document: anything the viewer may not see is the 404 of one that does not exist.
export default defineEventHandler(async (event) => {
  const slug = getRouterParam(event, 'slug')
  const key = getRouterParam(event, 'key')
  if (!slug || !key) throw createError({ statusCode: 400, message: 'Missing document' })
  const viewer = await caseViewer(event.context.session.personId)
  const { deal, doc } = await requireCaseDocument(viewer, slug, key)
  const list = await listCaseDocumentThreads(viewer, deal.id, doc)
  return {
    deal: { slug: deal.slug, name: deal.name },
    document: { id: doc.id, key: doc.key, title: doc.title, version: doc.version, contentType: doc.contentType },
    ...list,
    defaultVisibility: 'committee',
    publicShowsAuthor: false,
  }
})
