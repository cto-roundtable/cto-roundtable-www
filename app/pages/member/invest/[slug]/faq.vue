<template>
  <div class="faq-page text-left">
    <div v-if="!q.loaded.value" class="text-center py-8"><v-progress-circular indeterminate color="white" /></div>
    <v-alert v-else-if="q.failed.value" type="warning" variant="outlined">{{ t('invest.notFound') }}</v-alert>

    <template v-else-if="q.offering.value">
      <header class="mb-5">
        <h1 class="font-weight-bold mb-2" style="font-size: 1.6rem;">{{ t('invest.faq.title') }} · {{ q.offering.value.name }}</h1>
        <p class="intro mb-3">{{ t('invest.faq.intro', { name: q.offering.value.name }) }}</p>
        <i18n-t keypath="invest.faq.missing" tag="p" class="intro mb-0">
          <template #link>
            <NuxtLink :to="`/member/invest/${slug}/sporsmal`" class="inline-link">{{ t('invest.faq.missingLink') }}</NuxtLink>
          </template>
        </i18n-t>
      </header>

      <v-alert v-if="q.preview.value" type="info" variant="outlined" class="mb-5 text-left">{{ t('invest.preview') }}</v-alert>

      <p v-if="!groups.length" class="intro">{{ t('invest.faq.empty') }}</p>
      <div v-else class="d-flex justify-end mb-2">
        <v-btn size="small" variant="text" @click="toggleAll">
          {{ allOpen ? t('invest.faq.collapseAll') : t('invest.faq.expandAll') }}
        </v-btn>
      </div>

      <section v-for="g in groups" :key="g.section" class="mb-6">
        <h2 class="section-title">{{ g.section }}</h2>
        <v-expansion-panels v-model="open[g.section]" multiple variant="accordion" theme="dark" class="faq-panels">
          <v-expansion-panel v-for="it in g.items" :id="`faq-${it.id}`" :key="it.id" :value="it.id" class="faq-panel">
            <v-expansion-panel-title class="faq-q">
              <span class="flex-grow-1 pr-2">
                {{ it.question }}
                <span v-if="it.status && it.status !== 'published'" class="status-chip">
                  {{ it.status === 'draft' ? t('invest.faq.draftChip') : t('invest.faq.retiredChip') }}
                </span>
              </span>
              <span v-if="threadsOn(it.id).length" class="count" :title="t('invest.faq.threads', threadsOn(it.id).length)">
                <v-icon size="14">mdi-comment-outline</v-icon> {{ threadsOn(it.id).length }}
              </span>
            </v-expansion-panel-title>
            <v-expansion-panel-text>
              <InvestFaqAnswer :text="it.answer" />
              <div class="mt-2">
                <v-btn
                  v-if="asking !== it.id && it.status !== 'retired'"
                  size="small"
                  variant="text"
                  class="px-0"
                  prepend-icon="mdi-comment-question-outline"
                  @click="asking = it.id"
                >
                  {{ t('invest.faq.askAbout') }}
                </v-btn>
                <InvestQuestionComposer
                  v-if="asking === it.id"
                  class="mt-2"
                  :label="t('invest.questions.askLabel')"
                  :default-visibility="q.defaultVisibility.value"
                  :public-shows-author="q.publicShowsAuthor.value"
                  :send="(input) => q.ask({ ...input, faqItemId: it.id })"
                  :error-text="q.errorText"
                  cancellable
                  autofocus
                  @cancel="asking = null"
                />
              </div>
              <template v-if="threadsOn(it.id).length">
                <p class="list-label mt-4 mb-0">{{ t('invest.faq.threadsHeading') }}</p>
                <InvestQuestionThread
                  v-for="th in threadsOn(it.id)"
                  :key="th.id"
                  :thread="th"
                  :slug="slug"
                  show-status
                  :busy="busy === th.id"
                  @withdraw="withdraw"
                />
              </template>
            </v-expansion-panel-text>
          </v-expansion-panel>
        </v-expansion-panels>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
// An offering's FAQ (Snorre 2026-12-04): the committee's answers by section, each folded
// until opened (several at once), #faq-<id> opens one. Under an answer, "Spør om dette"
// asks about that point (a thread on the item, server/utils/investComments.ts), and the
// threads on it this member may see: shared with everyone, and their own. Everything from
// GET /api/member/invest/:slug/faq; the committee edits the FAQ on .../komite/sporsmal.
definePageMeta({ layout: 'member' })

const { t } = useI18n()
const route = useRoute()
const { session, checked } = useAuthSession()
const slug = computed(() => String(route.params.slug))
const q = useOfferingQuestions(slug, 'faq')

const open = ref<Record<string, string[]>>({})
const asking = ref<string | null>(null)
const busy = ref<string | null>(null)

const groups = computed(() => bySection(q.items.value))
const allOpen = computed(
  () => q.items.value.length > 0 && q.items.value.every((it) => open.value[it.section]?.includes(it.id)),
)

function threadsOn(itemId: string) {
  return q.threads.value.filter((th) => th.place.faqItemId === itemId && (!th.withdrawnAt || th.mine))
}

function toggleAll() {
  const next: Record<string, string[]> = {}
  if (!allOpen.value) for (const g of groups.value) next[g.section] = g.items.map((it) => it.id)
  open.value = next
}

/** #faq-<id>: open that item and bring it into view. */
function openFromHash() {
  const m = /^#faq-([0-9a-f-]{36})$/i.exec(route.hash)
  const it = m ? q.items.value.find((x) => x.id === m[1]) : null
  if (!it) return
  const list = open.value[it.section] ?? []
  if (!list.includes(it.id)) open.value = { ...open.value, [it.section]: [...list, it.id] }
  nextTick(() =>
    setTimeout(
      () => document.getElementById(`faq-${it.id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
      150,
    ),
  )
}

async function withdraw(id: string) {
  busy.value = id
  try {
    await q.withdraw(id)
  } finally {
    busy.value = null
  }
}

watch(
  () => checked.value && session.value.authenticated,
  async (ok) => {
    if (ok && !q.loaded.value) {
      await q.load()
      openFromHash()
    }
  },
  { immediate: true },
)
watch(() => route.hash, openFromHash)
</script>

<style scoped>
.faq-page {
  line-height: 1.6;
}
.intro {
  color: #aaa;
  font-size: 14px;
  line-height: 1.6;
  max-width: 640px;
}
.inline-link {
  color: #fff;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.section-title {
  font-size: 1.05rem;
  font-weight: 650;
  color: #fff;
  margin-bottom: 8px;
}
.faq-panels :deep(.v-expansion-panel) {
  background: #181818;
  color: #ddd;
  scroll-margin-top: 80px;
}
.faq-q {
  font-weight: 600;
  color: #fff;
  font-size: 15px;
  line-height: 1.4;
}
.count {
  color: #aaa;
  font-size: 12px;
  white-space: nowrap;
  margin-right: 6px;
}
.status-chip {
  font-size: 11px;
  font-weight: 700;
  color: #ffcc80;
  margin-left: 6px;
  text-transform: uppercase;
}
.list-label {
  color: #888;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
</style>
