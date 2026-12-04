// POST /api/member/invest/:slug/faq/:id/move  { dir: 'up' | 'down' }
// The committee moves an FAQ item one step within its section (409 at the end of it).
export default defineEventHandler(async (event) => {
  const { personId } = event.context.session
  const { offering } = await requireFaqManager(personId, getRouterParam(event, 'slug') ?? '')
  const body = (await readBody(event)) ?? {}
  await moveFaqItem(personId, offering.id, getRouterParam(event, 'id') ?? '', body.dir)
  return { ok: true }
})
