// POST /api/member/invest/:slug/faq  { section, question, answer, status?, origin? }
// The committee adds an FAQ item, at the end of its section (a new section goes last).
// Draft unless status says otherwise. Anyone else: the 404 of a missing offering.
export default defineEventHandler(async (event) => {
  const { personId } = event.context.session
  const { offering } = await requireFaqManager(personId, getRouterParam(event, 'slug') ?? '')
  const body = (await readBody(event)) ?? {}
  return await createFaqItem(personId, offering.id, body)
})
