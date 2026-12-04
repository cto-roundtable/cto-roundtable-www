// PATCH /api/member/invest/:slug/faq/:id  { section?, question?, answer?, status?, origin? }
// The committee edits an FAQ item, publishes it, retires it (never deleted) or moves it to
// another section (it goes to that section's end). Anyone else: the 404.
export default defineEventHandler(async (event) => {
  const { personId } = event.context.session
  const { offering } = await requireFaqManager(personId, getRouterParam(event, 'slug') ?? '')
  const body = (await readBody(event)) ?? {}
  await updateFaqItem(personId, offering.id, getRouterParam(event, 'id') ?? '', body)
  return { ok: true }
})
