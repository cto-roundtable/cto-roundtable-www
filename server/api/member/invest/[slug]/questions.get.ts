// GET /api/member/invest/:slug/questions
// Every question thread about the offering this viewer may see, from every place (a slide,
// the deck as a whole, an FAQ item, the offering in general), each with its place and the
// FAQ item made from it. A member: their own and the ones shared with everyone (no asker
// names on a thread they did not share); the committee: every thread with names, which is
// its inbox (server/utils/investComments.ts). The committee also gets the FAQ's sections,
// for "Legg i FAQ-en".
export default defineEventHandler(async (event) => {
  const { personId } = event.context.session
  const { offering, preview } = await requireVisibleOffering(personId, getRouterParam(event, 'slug') ?? '')
  const isCommittee = await isDocumentCommentReader(personId)
  const [threads, faq] = await Promise.all([
    listOfferingThreads({ personId, isCommittee }, offering.id),
    isCommittee ? listFaqItems(offering.id, true) : Promise.resolve(null),
  ])
  return {
    offering: { slug: offering.slug, name: offering.name },
    preview,
    canReply: isCommittee,
    threads,
    ...(faq ? { sections: [...new Set(faq.map((it) => it.section))] } : {}),
    defaultVisibility: DEFAULT_VISIBILITY,
    publicShowsAuthor: PUBLIC_SHOWS_AUTHOR,
  }
})
