// Every question thread about an offering this viewer may see, from every place (the deck,
// an FAQ item, the offering in general), for Spørsmål og svar and the committee's inbox;
// or, with `faq`, the FAQ page's items and the threads asked on them. One load, and the
// actions every place shares (ask, reply, "for alle", withdraw, "Legg i FAQ-en"). Who sees
// what is the server's (server/utils/investComments.ts, investFaq.ts).
import type { MaybeRefOrGetter } from 'vue'
import type { CommentVisibility, DocumentThread } from '~/composables/useDocumentComments'
import type { ThreadPlace } from '~/utils/investQuestions'

export interface QuestionThread extends DocumentThread {
  place: ThreadPlace
  faqItem: { id: string; question: string; status?: string } | null
}

export interface FaqItem {
  id: string
  section: string
  question: string
  answer: string
  // The committee only:
  status?: 'draft' | 'published' | 'retired'
  origin?: { kind: 'meeting' | 'slack' | 'thread' | 'document'; label: string; date?: string; ref?: string }[]
  fromThreadId?: string | null
  publishedAt?: string | null
  updatedAt?: string
}

export function useOfferingQuestions(slug: MaybeRefOrGetter<string>, what: 'questions' | 'faq' = 'questions') {
  const { t, te } = useI18n()
  const { $posthog } = useNuxtApp()

  const loaded = ref(false)
  const failed = ref(false)
  const offering = ref<{ slug: string; name: string } | null>(null)
  const preview = ref(false)
  const canReply = ref(false)
  const threads = ref<QuestionThread[]>([])
  const items = ref<FaqItem[]>([])
  const sections = ref<string[]>([])
  const defaultVisibility = ref<CommentVisibility>('committee')
  const publicShowsAuthor = ref(true)

  const base = computed(() => `/api/member/invest/${toValue(slug)}`)

  async function load() {
    try {
      if (what === 'faq') {
        const res = await $fetch<any>(`${base.value}/faq`)
        canReply.value = res.canManage
        items.value = res.items
        sections.value = [...new Set((res.items as FaqItem[]).map((it) => it.section))]
        common(res)
      } else {
        const res = await $fetch<any>(`${base.value}/questions`)
        canReply.value = res.canReply
        sections.value = res.sections ?? []
        common(res)
      }
      failed.value = false
    } catch {
      failed.value = true
    } finally {
      loaded.value = true
    }
  }

  function common(res: any) {
    offering.value = res.offering
    preview.value = res.preview
    threads.value = res.threads
    defaultVisibility.value = res.defaultVisibility
    publicShowsAuthor.value = res.publicShowsAuthor
  }

  /** A question on the offering in general, or on an FAQ item. The new thread's id. */
  async function ask(input: { body: string; visibility: CommentVisibility; faqItemId?: string | null }) {
    const res = await $fetch<{ id: string }>(`${base.value}/questions`, {
      method: 'POST',
      body: { kind: 'question', body: input.body, visibility: input.visibility, faqItemId: input.faqItemId ?? null },
    })
    $posthog?.capture?.('invest_question_asked', {
      slug: toValue(slug),
      place: input.faqItemId ? 'faq' : 'general',
      visibility: input.visibility,
    })
    await load()
    return res.id
  }

  async function reply(threadId: string, body: string, isPublic: boolean) {
    await $fetch(`${base.value}/comments/${threadId}/reply`, { method: 'POST', body: { body, public: isPublic } })
    await load()
  }

  async function setPublic(replyId: string, value: boolean) {
    await $fetch(`${base.value}/comments/${replyId}/public`, { method: 'POST', body: { public: value } })
    await load()
  }

  async function withdraw(id: string) {
    await $fetch(`${base.value}/comments/${id}/withdraw`, { method: 'POST' })
    await load()
  }

  async function promote(
    threadId: string,
    input: { section: string; question: string; answer: string; status: string },
  ) {
    const res = await $fetch<{ id: string }>(`${base.value}/questions/${threadId}/faq`, { method: 'POST', body: input })
    await load()
    return res.id
  }

  async function createItem(input: { section: string; question: string; answer: string; status: string }) {
    const res = await $fetch<{ id: string }>(`${base.value}/faq`, { method: 'POST', body: input })
    await load()
    return res.id
  }

  async function updateItem(id: string, patch: Partial<Pick<FaqItem, 'section' | 'question' | 'answer' | 'status'>>) {
    await $fetch(`${base.value}/faq/${id}`, { method: 'PATCH', body: patch })
    await load()
  }

  async function moveItem(id: string, dir: 'up' | 'down') {
    await $fetch(`${base.value}/faq/${id}/move`, { method: 'POST', body: { dir } })
    await load()
  }

  /** The server's error as words (its message is an i18n key). */
  function errorText(e: any): string {
    const key = e?.data?.message
    return key && te(key) ? t(key) : t('invest.comments.errors.unknown')
  }

  return {
    loaded,
    failed,
    offering,
    preview,
    canReply,
    threads,
    items,
    sections,
    defaultVisibility,
    publicShowsAuthor,
    load,
    ask,
    reply,
    setPublic,
    withdraw,
    promote,
    createItem,
    updateItem,
    moveItem,
    errorText,
  }
}

export type OfferingQuestions = ReturnType<typeof useOfferingQuestions>
