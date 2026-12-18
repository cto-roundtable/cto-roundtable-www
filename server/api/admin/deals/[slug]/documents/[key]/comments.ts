// POST /api/admin/deals/:slug/documents/:key/comments
//   {body, page?, point?: {x, y}, kind?: 'comment' | 'founder_question', version?}
// An agent leaves a thought ON a case document (a founder's deck): on a page, optionally at a
// point (x, y in % of the page, from the top left), or on the document as a whole. Written
// on the current version unless `version` names one. Stored as the agent (this token's
// name), never as a person; the token's owner answers for it. Only the committee sees it,
// labelled as an agent, on the deck and in the case's input. 201 with the comment.
// Scope comments:write (a committee scope: the owner must be in current-komite).
// Contract: memory votes/admin-api.md in the ctori-4 project.
export default defineAdminRoute({
  POST: {
    scope: 'comments:write',
    handler: async (event, caller, audit) => {
      const slug = getRouterParam(event, 'slug')
      const key = getRouterParam(event, 'key')
      if (!slug || !key) throw createError({ statusCode: 400, message: 'Missing deal or key' })
      audit.targetType = 'deal'
      audit.targetId = slug
      audit.summary.key = key
      const body = await readBody(event).catch(() => null)
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw createError({ statusCode: 400, message: 'Body must be a JSON object' })
      }
      const deal = await adminRequireDeal(slug)
      const result = await addAgentDocumentComment(caller, deal, key, body as Record<string, unknown>)
      // The audit row holds ids and the place, never the comment's text.
      audit.summary.commentId = result.comment.id
      audit.summary.version = result.comment.document.version
      audit.summary.page = result.comment.page
      setResponseStatus(event, 201)
      return result
    },
  },
})
