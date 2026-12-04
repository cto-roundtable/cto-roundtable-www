// POST /api/member/invest/:slug/questions/:id/faq  { section, question, answer, status? }
// "Legg i FAQ-en": the committee makes an FAQ item (published unless status says draft)
// from a question thread. It points back at the thread (from_thread_id), and its origin
// names the thread, never the asker (server/utils/investFaq.ts). Anyone else: the 404.
export default defineEventHandler(async (event) => {
  const { personId } = event.context.session
  const { offering } = await requireFaqManager(personId, getRouterParam(event, 'slug') ?? '')
  const body = (await readBody(event)) ?? {}
  return await promoteThreadToFaq(personId, offering.id, getRouterParam(event, 'id') ?? '', body)
})
