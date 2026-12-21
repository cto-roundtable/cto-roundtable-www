// GET /api/member/invest/:slug/confirmation/brreg/:orgnr
// The holding's name and address from Brønnøysund, for the member to see before they confirm.
// Only for someone who may see the offering, only a valid Norwegian org nr (mod 11). What is
// SAVED is looked up again on the server (saveConfirmation), never taken from this answer.
export default defineEventHandler(async (event) => {
  const { personId } = event.context.session
  const slug = getRouterParam(event, 'slug') ?? ''
  await requireVisibleOffering(personId, slug)
  const orgNumber = parseNorwegianOrgNumber(getRouterParam(event, 'orgnr') ?? '')
  if (!orgNumber) throw createError({ statusCode: 400, message: 'invest.confirm.errors.orgNumberNo' })
  const company = await lookupBrreg(orgNumber)
  if (!company) throw createError({ statusCode: 404, message: 'invest.confirm.errors.brregUnknown' })
  return company
})
