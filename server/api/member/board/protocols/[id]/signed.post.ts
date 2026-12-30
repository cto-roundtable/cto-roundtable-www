// POST /api/member/board/protocols/:id/signed
// Board-only: register an externally signed protocol. The form is described in
// server/utils/signedUpload.ts.
//
// The file and the signatures arrive together on purpose. The board signs with
// BankID outside the portal, so what comes back is a document plus knowledge of
// who signed it and when. Accepting the file alone would produce a register that
// looks complete and proves nothing.
export default defineEventHandler(async (event) => {
  const personId = await requireBoard(event)

  const id = getRouterParam(event, 'id')
  if (!id) throw createError({ statusCode: 400, message: 'Missing protocol' })

  const protocol = await attachSignedProtocol({
    protocolId: id,
    ...(await readSignedUpload(event)),
    registeredBy: personId,
    // Provenance of the RECORD, not of the signing act. For 'bankid' the proof
    // of who signed lives in the PDF's own signature; this says who told the
    // portal about it.
    ip: getRequestIP(event, { xForwardedFor: true }) ?? null,
    userAgent: getRequestHeader(event, 'user-agent') ?? null,
  })

  return { protocol }
})
