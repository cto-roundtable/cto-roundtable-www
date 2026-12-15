// Sweden admission votes on the client (server/utils/admissionsFlag.ts, Sweden's switch):
// the server sends `swedenAdmission` on /api/auth/session. `visible`: may this viewer see
// them at all (on and a voter or manager, or a manager looking while it is off).
// `preview`: a manager looking while it is off. `canView`: may this viewer open the pages
// (also a Stockholm member who votes on nothing: they see that a vote runs and why they
// have no ballot, Snorre 2026-12-15). The nav stays on `visible`. The server decides; this
// only picks the nav and the page guard.
export function useSwedenAdmissionFlag() {
  const { session } = useAuthSession()
  const state = computed(() => session.value.swedenAdmission ?? null)
  const enabled = computed(() => state.value?.enabled === true)
  const isManager = computed(() => state.value?.isManager === true)
  const isVoter = computed(() => state.value?.isVoter === true)
  const visible = computed(() => isManager.value || (enabled.value && isVoter.value))
  const preview = computed(() => !enabled.value && isManager.value)
  const isMember = computed(() => session.value.chapters?.includes('se') === true)
  const canView = computed(() => visible.value || (enabled.value && isMember.value))
  return { enabled, isManager, isVoter, isMember, visible, canView, preview }
}
