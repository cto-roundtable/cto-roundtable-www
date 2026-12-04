// GET /api/member/invest/:slug/faq
// The offering's FAQ: published items for every member who can see the offering, every
// item (drafts, retired, with origin) for the investment committee, and the threads asked
// on FAQ items this viewer may see (the same rules as the deck's: their own, the ones
// shared with everyone; the committee all, with names). server/utils/investFaq.ts and
// investComments.ts.
export default defineEventHandler(async (event) => {
  const { personId } = event.context.session
  const { offering, preview } = await requireVisibleOffering(personId, getRouterParam(event, 'slug') ?? '')
  const isCommittee = await isDocumentCommentReader(personId)
  const [items, threads] = await Promise.all([
    listFaqItems(offering.id, isCommittee),
    listOfferingThreads({ personId, isCommittee }, offering.id, { faqOnly: true }),
  ])
  return {
    offering: { slug: offering.slug, name: offering.name },
    preview,
    canManage: isCommittee,
    items,
    threads,
    defaultVisibility: DEFAULT_VISIBILITY,
    publicShowsAuthor: PUBLIC_SHOWS_AUTHOR,
  }
})
