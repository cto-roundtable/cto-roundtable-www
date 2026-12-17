// The comments on one document of a case (a founder's pitch deck), for the deck's comment
// layer (InvestDeckCommentLayer, the same as the CTORI deck's). Same shape as
// useDocumentComments, so the layer does not know which it has. What a viewer gets is decided
// on the server (server/utils/caseDeckRules.ts): the committee sees every thread with names
// (agents labelled), a member their own. There is no "alle" on a case (decision 2026-10-22 §5).
import type { MaybeRefOrGetter } from 'vue'
import type { CommentVisibility, DocumentThread, NewDocumentComment } from '~/composables/useDocumentComments'

export interface CaseDocumentMeta {
  id: string
  key: string
  title: string
  version: number
  contentType: string
}

export function useCaseDocumentComments(slug: MaybeRefOrGetter<string>, docKey: MaybeRefOrGetter<string>) {
  const { t, te } = useI18n()
  const { $posthog } = useNuxtApp()

  const loaded = ref(false)
  const canReply = ref(false)
  const version = ref(0)
  const outline = ref<{ id: string; title: string }[]>([])
  const threads = ref<DocumentThread[]>([])
  const defaultVisibility = ref<CommentVisibility>('committee')
  const publicShowsAuthor = ref(false)
  const document = ref<CaseDocumentMeta | null>(null)
  const dealName = ref('')

  const base = computed(() => `/api/member/deals/${toValue(slug)}`)
  const listUrl = computed(() => `${base.value}/doc/${toValue(docKey)}/comments`)

  async function load() {
    const res = await $fetch<{
      deal: { slug: string; name: string }
      document: CaseDocumentMeta
      canReply: boolean
      version: number
      threads: DocumentThread[]
    }>(listUrl.value)
    dealName.value = res.deal.name
    document.value = res.document
    canReply.value = res.canReply
    version.value = res.version
    threads.value = res.threads
    loaded.value = true
  }

  /** Pins a comment on the current version; the new thread's id. */
  async function add(input: NewDocumentComment): Promise<string> {
    const { from, visibility: _visibility, ...body } = input
    const res = await $fetch<{ id: string }>(listUrl.value, { method: 'POST', body })
    $posthog?.capture?.('case_document_comment_added', {
      slug: toValue(slug),
      key: toValue(docKey),
      kind: input.kind,
      onPage: Boolean(input.slide),
      from,
    })
    await load()
    return res.id
  }

  async function reply(threadId: string, body: string, _isPublic: boolean) {
    await $fetch(`${base.value}/comments/${threadId}/reply`, { method: 'POST', body: { body } })
    await load()
  }

  /** Nothing on a case is "for alle"; here so the layer can hold either kind of document. */
  async function setPublic(_replyId: string, _value: boolean) {}

  async function withdraw(id: string) {
    await $fetch(`${base.value}/comments/${id}/withdraw`, { method: 'POST' })
    await load()
  }

  /** The server's error as words (its message is an i18n key). */
  function errorText(e: any): string {
    const key = e?.data?.message
    return key && te(key) ? t(key) : t('invest.comments.errors.unknown')
  }

  const answered = (th: DocumentThread) => th.replies.some((r) => !r.withdrawnAt)

  return {
    loaded,
    canReply,
    version,
    outline,
    threads,
    defaultVisibility,
    publicShowsAuthor,
    load,
    add,
    reply,
    setPublic,
    withdraw,
    errorText,
    answered,
    document,
    dealName,
  }
}
