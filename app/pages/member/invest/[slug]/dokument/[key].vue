<template>
  <div class="invest-doc text-left">
    <NuxtLink :to="`/member/invest/${slug}`" class="back-link">
      <v-icon size="16">mdi-arrow-left</v-icon> {{ t('invest.documents.back') }}
    </NuxtLink>

    <h1 class="font-weight-bold my-3" style="font-size: 1.4rem;">{{ title || t('invest.documents.loading') }}</h1>

    <v-alert v-if="missing" type="warning" variant="outlined">{{ t('invest.documents.missing') }}</v-alert>

    <!-- One slide at a time, links out in a new tab (components/document/DocumentViewer),
         with comments in it: huddle's review-kit bridge in the frame, our layer over it. -->
    <template v-else-if="checked && session.authenticated">
      <DocumentViewer ref="viewer" :src="src" :title="title" :scripts="frameScripts" @message="onFrame">
        <template #toolbar>
          <v-btn
            size="small"
            variant="text"
            :icon="mobile ? 'mdi-comment-question-outline' : undefined"
            :prepend-icon="mobile ? undefined : 'mdi-comment-question-outline'"
            :aria-label="t('invest.questions.askDeck')"
            :title="t('invest.questions.askDeck')"
            :density="mobile ? 'compact' : undefined"
            class="ask-deck"
            @click="layer?.askWhole()"
          >
            <!-- A default slot replaces Vuetify's `icon`, so the phone's icon goes in here. -->
            <v-icon v-if="mobile">mdi-comment-question-outline</v-icon>
            <template v-else>{{ t('invest.questions.askDeck') }}</template>
          </v-btn>
          <v-btn
            size="small"
            :variant="commenting ? 'flat' : 'text'"
            :color="commenting ? 'white' : undefined"
            :icon="mobile ? 'mdi-comment-plus-outline' : undefined"
            :prepend-icon="mobile ? undefined : 'mdi-comment-plus-outline'"
            :aria-pressed="commenting"
            :aria-label="t('invest.comments.inline.toggle')"
            :title="t('invest.comments.inline.toggleHint')"
            :density="mobile ? 'compact' : undefined"
            class="comment-toggle"
            @click="commenting = !commenting"
          >
            <v-icon v-if="mobile">mdi-comment-plus-outline</v-icon>
            <template v-else>{{ t('invest.comments.inline.toggle') }}</template>
          </v-btn>
        </template>
        <template #overlay>
          <InvestDeckCommentLayer ref="layer" :comments="comments" :viewer="viewer" :commenting="commenting" />
        </template>
      </DocumentViewer>
      <!-- No list under the deck (Snorre 2026-12-04): what is shared with everyone is on Spørsmål og svar. -->
      <p class="shared-line">
        {{ t('invest.questions.deckLine', shared) }} ·
        <NuxtLink :to="`/member/invest/${slug}/sporsmal`">{{ t('invest.questions.deckLink') }}</NuxtLink>
      </p>
    </template>
  </div>
</template>

<script setup lang="ts">
// One offering document (the deck) inside the portal, behind login, so the invitation
// can link here instead of to a share link that expires. Members comment in it
// (InvestDeckCommentLayer): on a spot in a slide, or on the deck as a whole ("Spør om
// presentasjonen"). The list that was under it is gone (Snorre 2026-12-04): what is shared
// with everyone is on Spørsmål og svar, from every place. ?thread=<id> opens a thread on
// its slide (the links from Spørsmål og svar and the committee's inbox).
import { useDisplay } from 'vuetify'
import bridge from '~/vendor/huddle-review-kit/review-bridge.js?raw'

definePageMeta({ layout: 'member' })

const { t } = useI18n()
const route = useRoute()
const { session, checked } = useAuthSession()

const slug = computed(() => String(route.params.slug))
const key = computed(() => String(route.params.key))
const src = computed(() => `/api/member/invest/${slug.value}/documents/${key.value}`)
const title = ref('')
const missing = ref(false)
const { mobile } = useDisplay()
const frameScripts = [bridge]
const viewer = ref<any>(null)
const layer = ref<{
  onFrame: (m: Record<string, unknown>) => void
  open: (id: string) => void
  askWhole: () => void
} | null>(null)
// "Kommenter": a tap in the deck comments on what it hits. Off, the deck is just read
// (selected words still get a "Kommenter" chip).
const commenting = ref(false)
const comments = useDocumentComments(slug, key)
const shared = computed(() => comments.threads.value.filter((th) => th.public && !th.withdrawnAt).length)

// ?thread=<id>: open it once the frame and the threads are there (open() goes to its slide).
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

watch(
  () => checked.value && session.value.authenticated,
  (ok) => {
    if (ok && !comments.loaded.value) comments.load().then(openPending, () => {})
  },
  { immediate: true },
)

watchEffect(async () => {
  if (!checked.value || !session.value.authenticated || title.value || missing.value) return
  try {
    const page = await $fetch<{ documents: { key: string; title: string }[] }>(`/api/member/invest/${slug.value}`)
    const doc = page.documents.find((d) => d.key === key.value)
    if (doc) title.value = doc.title
    else missing.value = true
  } catch {
    missing.value = true
  }
})
</script>

<style scoped>
.shared-line {
  color: #aaa;
  font-size: 14px;
  margin-top: 12px;
}
.shared-line a {
  color: #fff;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.back-link {
  color: #ccc;
  font-size: 14px;
  text-decoration: none;
}
.back-link:hover {
  color: #fff;
}
</style>
