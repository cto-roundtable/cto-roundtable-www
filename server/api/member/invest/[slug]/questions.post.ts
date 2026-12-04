// POST /api/member/invest/:slug/questions
// { body, visibility?: 'committee' | 'all', kind?: 'question' | 'comment', faqItemId? }
// A question that is not on a document: on an FAQ item ("Spør om dette"), or on the
// offering in general ("Still et spørsmål"). Anyone who may see the offering; the writer
// chooses who sees it, the committee answers (server/utils/investComments.ts).
export default defineEventHandler(async (event) => {
  const { personId } = event.context.session
  const { offering } = await requireVisibleOffering(personId, getRouterParam(event, 'slug') ?? '')
  const isCommittee = await isDocumentCommentReader(personId)
  const body = (await readBody(event)) ?? {}
  return await addOfferingQuestion(personId, offering.id, isCommittee, body)
})
