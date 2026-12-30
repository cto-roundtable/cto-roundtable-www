// POST /api/member/board/meetings/:slug/signed-minutes
// Board-only: file the signed minutes of an årsmøte (board_meetings.kind other
// than 'board'). The form is described in server/utils/signedUpload.ts.
//
// Unlike a styreprotokoll there is nothing to issue first: the document was
// written and signed outside the portal, so the signed PDF is the only file.
// A second upload is a new version, and the first is kept as replaced.
export default defineEventHandler(async (event) => {
  const personId = await requireBoard(event)

  const slug = getRouterParam(event, 'slug')
  if (!slug) throw createError({ statusCode: 400, message: 'Missing slug' })

  const protocol = await fileSignedMinutes({
    meetingSlug: slug,
    ...(await readSignedUpload(event)),
    registeredBy: personId,
    ip: getRequestIP(event, { xForwardedFor: true }) ?? null,
    userAgent: getRequestHeader(event, 'user-agent') ?? null,
  })

  setResponseStatus(event, 201)
  return { protocol }
})
