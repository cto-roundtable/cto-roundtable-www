// GET /api/member/invest/:slug
// The offering, the member's own answer, what we already know about them (last time,
// their holdings, names only) and the anonymous totals. Also the member's own sign-up
// for an online info session, and for the committee how many have signed up (the list
// itself is on GET .../komite), and the candidate times for that session with the
// member's own ticks, and the counts for the FAQ and question cards. 404 for an offering they may not see
// (server/utils/invest.ts: requireVisibleOffering).
export default defineEventHandler(async (event) => {
  const { personId } = event.context.session
  const slug = getRouterParam(event, 'slug') ?? ''
  const { offering, preview } = await requireVisibleOffering(personId, slug)

  const [mine, session, picks, sessionTimes, known, aggregate, documents, isCommittee, faqItems, counts] =
    await Promise.all([
      getMyInterest(offering.id, personId),
      getMySessionSignup(offering.id, personId),
      getMyPicks(offering.id, personId),
      listSessionTimes(offering.id),
      getKnownForInterest(offering.id, personId),
      getInterestAggregate(offering.id),
      listOfferingDocuments(offering.id),
      isDocumentCommentReader(personId),
      countPublishedFaqItems(offering.id),
      threadCounts(offering.id),
    ])
  // The committee answers comments on the documents: how many wait on it, per document.
  const unanswered = isCommittee ? await unansweredDocumentThreads(offering.id) : null
  // The committee's link to its page says how many want an online session.
  const sessionSignups = isCommittee ? await listSessionSignups(offering.id) : null

  return {
    offering: {
      slug: offering.slug,
      name: offering.name,
      status: offering.status,
      amountOptions: offering.amountOptions,
      amountMin: offering.amountMin,
      amountStep: offering.amountStep,
      minNok: offering.minNok,
      interestClosesAt: offering.interestClosesAt,
    },
    preview,
    mine,
    // The member's own sign-up with the times they ticked, and the committee's candidate
    // times (the link only on the chosen one: server/utils/investSessionTimes.ts).
    session: session ? { ...session, picks } : null,
    sessionTimes: memberView(sessionTimes),
    sessionOpen: sessionSignupOpen(offering.status, preview),
    ...(sessionSignups ? { committee: { sessionSignups: sessionSignups.length } } : {}),
    // The FAQ and Spørsmål og svar cards under the deck: published items, threads everyone
    // sees, and for the committee the threads from every place that wait on it.
    faq: { items: faqItems },
    questions: { shared: counts.shared, ...(isCommittee ? { waiting: counts.waiting } : {}) },
    lastTime: known.lastTime,
    holdings: known.holdings.map((h) => h.name),
    aggregate,
    documents: documents.map(({ key, title, version, publishedAt }) => ({
      key,
      title,
      version,
      publishedAt,
      ...(unanswered ? { unanswered: unanswered[key] ?? 0 } : {}),
    })),
  }
})
