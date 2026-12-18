<template>
  <div class="case-doc text-left">
    <NuxtLink :to="`/member/caser/${slug}#materiale`" class="back-link">
      <v-icon size="16">mdi-arrow-left</v-icon> {{ comments.dealName.value || t('deals.deck.back') }}
    </NuxtLink>

    <h1 class="font-weight-bold my-3" style="font-size: 1.4rem;">{{ doc?.title || t('deals.deck.loading') }}</h1>

    <v-alert v-if="missing" type="warning" variant="outlined">{{ t('deals.deck.missing') }}</v-alert>
    <v-alert v-else-if="failed" type="warning" variant="outlined">
      {{ t('deals.deck.failed') }}
      <a v-if="doc" :href="rawHref" target="_blank" rel="noopener" class="raw-inline">{{ t('deals.case.docRaw') }}</a>
    </v-alert>

    <template v-else-if="doc">
      <div v-if="!html" class="rendering">
        <v-progress-circular indeterminate size="22" color="white" class="mr-3" />
        {{ progress.total ? t('deals.deck.rendering', { n: progress.done, count: progress.total }) : t('deals.deck.loading') }}
      </div>
      <!-- The pages as images in the sandboxed frame (app/utils/pdfPages.ts), one at a time,
           with comments pinned to a page and a point: the CTORI deck's layer over our own
           frame script. -->
      <DocumentViewer
        v-else
        ref="viewer"
        :src="rawHref"
        :html="html"
        :title="doc.title"
        :scripts="frameScripts"
        @message="onFrame"
      >
        <template #toolbar>
          <v-btn
            size="small"
            variant="text"
            :icon="mobile ? 'mdi-comment-text-outline' : undefined"
            :prepend-icon="mobile ? undefined : 'mdi-comment-text-outline'"
            :aria-label="t('deals.deck.commentWhole')"
            :title="t('deals.deck.commentWhole')"
            :density="mobile ? 'compact' : undefined"
            @click="layer?.askWhole()"
          >
            <!-- A default slot replaces Vuetify's `icon`, so the phone's icon goes in here. -->
            <v-icon v-if="mobile">mdi-comment-text-outline</v-icon>
            <template v-else>{{ t('deals.deck.commentWhole') }}</template>
          </v-btn>
          <v-btn
            size="small"
            :variant="commenting ? 'flat' : 'text'"
            :color="commenting ? 'white' : undefined"
            :icon="mobile ? 'mdi-comment-plus-outline' : undefined"
            :prepend-icon="mobile ? undefined : 'mdi-comment-plus-outline'"
            :aria-pressed="commenting"
            :aria-label="t('invest.comments.inline.toggle')"
            :title="t('deals.deck.toggleHint')"
            :density="mobile ? 'compact' : undefined"
            class="comment-toggle"
            @click="commenting = !commenting"
          >
            <v-icon v-if="mobile">mdi-comment-plus-outline</v-icon>
            <template v-else>{{ t('invest.comments.inline.toggle') }}</template>
          </v-btn>
          <v-btn
            :href="rawHref"
            target="_blank"
            rel="noopener"
            icon="mdi-download"
            variant="text"
            size="small"
            :title="t('deals.case.docRaw')"
            :aria-label="t('deals.case.docRaw')"
            @click="track('raw')"
          />
        </template>
        <template #overlay>
          <InvestDeckCommentLayer
            ref="layer"
            :comments="comments"
            :viewer="viewer"
            :commenting="commenting"
            :kinds="kinds"
            kind-prefix="deals.comments.kind"
            :visibilities="['committee']"
            unit="page"
          />
        </template>
      </DocumentViewer>

      <p class="note">
        <template v-if="comments.canReply.value">
          {{ t('deals.deck.noteCommittee', { n: open, agents }) }}
        </template>
        <template v-else>{{ t('deals.deck.noteMember') }}</template>
        <template v-if="cut"> {{ t('deals.deck.cut', { n: pagesShown, count: cut }) }}</template>
      </p>
    </template>
  </div>
</template>

<script setup lang="ts">
// A case document (a founder's pitch deck, a PDF) inside the portal, commentable like the
// CTORI deck: switch on "Kommenter" and tap where on a page, or comment on the document as
// a whole. Comments are input on the case (the committee sees them with names, a member
// only their own), and agents leave theirs through the admin API, labelled as agents. The
// raw file stays a download away. ?thread=<id> opens a thread on its page.
import { useDisplay } from 'vuetify'

definePageMeta({ layout: 'member' })

const { t, locale } = useI18n()
const route = useRoute()
const { session, checked } = useAuthSession()
const { mobile } = useDisplay()
const { $posthog } = useNuxtApp()

const slug = computed(() => String(route.params.slug))
const key = computed(() => String(route.params.key))
const comments = useCaseDocumentComments(slug, key)
const doc = computed(() => comments.document.value)
const rawHref = computed(() => (doc.value ? `/api/member/deals/${slug.value}/documents/${doc.value.id}` : ''))
const kinds = ['comment', 'founder_question'] as const

const missing = ref(false)
const failed = ref(false)
const html = ref('')
const progress = reactive({ done: 0, total: 0 })
const pagesShown = ref(0)
const cut = ref(0)
const frameScripts = [pdfPinsScript()]
const viewer = ref<any>(null)
const layer = ref<{
  onFrame: (m: Record<string, unknown>) => void
  open: (id: string) => void
  askWhole: () => void
} | null>(null)
const commenting = ref(false)

const open = computed(() => comments.threads.value.filter((th) => !th.withdrawnAt).length)
const agents = computed(() => comments.threads.value.filter((th) => !th.withdrawnAt && th.agent).length)

function track(how: 'view' | 'raw') {
  if (!doc.value) return
  $posthog?.capture?.('deal_document_opened', { slug: slug.value, key: doc.value.key, version: doc.value.version, how })
}

// ?thread=<id>: open it once the frame and the threads are there (open() goes to its page).
let pendingThread = typeof route.query.thread === 'string' ? route.query.thread : null
function openPending() {
  if (!pendingThread || !comments.loaded.value || !layer.value) return
  if (!comments.threads.value.some((th) => th.id === pendingThread)) return
  const id = pendingThread
  pendingThread = null
  setTimeout(() => layer.value?.open(id), 300)
}

function onFrame(m: Record<string, unknown>) {
  layer.value?.onFrame(m)
  if (m.hb === 1 && m.type === 'ready') openPending()
}

async function render() {
  if (!doc.value) return
  if (doc.value.contentType !== 'application/pdf') {
    // Only a PDF has pages to pin to; anything else opens as the file.
    window.location.replace(rawHref.value)
    return
  }
  try {
    const res = await fetch(rawHref.value, { credentials: 'same-origin' })
    if (!res.ok) throw new Error(String(res.status))
    const { pages, total } = await renderPdfPages(await res.arrayBuffer(), (done, count) => {
      progress.done = done
      progress.total = count
    })
    pagesShown.value = pages.length
    cut.value = total > pages.length ? total : 0
    html.value = pdfPagesHtml(pages, {
      lang: locale.value,
      pageLabel: (n) => t('invest.comments.inline.onPage', { n }),
    })
    track('view')
  } catch (err) {
    console.error('[case-doc] could not render the PDF', err)
    failed.value = true
  }
}

watch(
  () => checked.value && session.value.authenticated,
  async (ok) => {
    if (!ok || comments.loaded.value) return
    try {
      await comments.load()
    } catch {
      missing.value = true
      return
    }
    openPending()
    await render()
  },
  { immediate: true },
)
</script>

<style scoped>
.back-link {
  color: #ccc;
  font-size: 14px;
  text-decoration: none;
}
.back-link:hover {
  color: #fff;
}
.rendering {
  display: flex;
  align-items: center;
  color: #ccc;
  font-size: 14px;
  padding: 24px 0;
}
.note {
  color: #aaa;
  font-size: 14px;
  margin-top: 12px;
}
.raw-inline {
  color: #fff;
  margin-left: 6px;
  text-decoration: underline;
}
</style>
