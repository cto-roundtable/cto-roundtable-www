<template>
  <div class="qa-page text-left">
    <div v-if="!q.loaded.value" class="text-center py-8"><v-progress-circular indeterminate color="white" /></div>
    <v-alert v-else-if="q.failed.value" type="warning" variant="outlined">{{ t('invest.notFound') }}</v-alert>

    <template v-else-if="q.offering.value">
      <header class="mb-5">
        <h1 class="font-weight-bold mb-2" style="font-size: 1.6rem;">{{ t('invest.questions.title') }}</h1>
        <p class="intro mb-2">{{ t('invest.questions.intro', { name: q.offering.value.name }) }}</p>
        <div class="d-flex flex-wrap" style="gap: 16px;">
          <NuxtLink :to="`/member/invest/${slug}/faq`" class="inline-link">
            <v-icon size="15">mdi-book-open-variant</v-icon> {{ t('invest.questions.seeFaq') }}
          </NuxtLink>
          <NuxtLink v-if="q.canReply.value" :to="`/member/invest/${slug}/komite/sporsmal`" class="inline-link">
            <v-icon size="15">mdi-account-group-outline</v-icon> {{ t('nav.investCommitteeQuestions') }}
          </NuxtLink>
        </div>
      </header>

      <v-alert v-if="q.preview.value" type="info" variant="outlined" class="mb-5 text-left">{{ t('invest.preview') }}</v-alert>

      <section class="ask mb-8">
        <h2 class="section-title">{{ t('invest.questions.askHeading') }}</h2>
        <InvestQuestionComposer
          :label="t('invest.questions.askLabel')"
          :default-visibility="q.defaultVisibility.value"
          :public-shows-author="q.publicShowsAuthor.value"
          :send="(input) => q.ask(input)"
          :error-text="q.errorText"
        />
      </section>

      <section class="mb-8">
        <h2 class="section-title">{{ t('invest.questions.sharedHeading') }} ({{ shared.length }})</h2>
        <p v-if="!shared.length" class="intro">{{ t('invest.questions.sharedEmpty') }}</p>
        <InvestQuestionThread v-for="th in shared" :key="th.id" :thread="th" :slug="slug" show-place />
      </section>

      <section class="mb-8">
        <h2 class="section-title">{{ t('invest.questions.mineHeading') }} ({{ mine.length }})</h2>
        <p v-if="!mine.length" class="intro">{{ t('invest.questions.mineEmpty') }}</p>
        <InvestQuestionThread
          v-for="th in mine"
          :key="th.id"
          :thread="th"
          :slug="slug"
          show-place
          show-status
          :busy="busy === th.id"
          @withdraw="withdraw"
        />
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
// Spørsmål og svar for an offering (Snorre 2026-12-04): ask the committee about anything
// ("Still et spørsmål", a thread on the offering in general), every thread shared with
// everyone from every place (a slide, the deck, an FAQ item, here) with a chip that links
// back to where it was asked and "I FAQ-en" when it became an FAQ item, and the member's
// own threads with how far each has come. The server decides what each viewer gets
// (GET /api/member/invest/:slug/questions); the committee works on .../komite/sporsmal.
definePageMeta({ layout: 'member' })

const { t } = useI18n()
const route = useRoute()
const { session, checked } = useAuthSession()
const slug = computed(() => String(route.params.slug))
const q = useOfferingQuestions(slug)
const busy = ref<string | null>(null)

const newestFirst = <T extends { createdAt: string }>(list: T[]) =>
  [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
// Shared with everyone, by others (the member's own are under "Dine", with their status).
const shared = computed(() => newestFirst(q.threads.value.filter((th) => th.public && !th.withdrawnAt && !th.mine)))
const mine = computed(() => newestFirst(q.threads.value.filter((th) => th.mine)))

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
  (ok) => {
    if (ok && !q.loaded.value) q.load()
  },
  { immediate: true },
)
</script>

<style scoped>
.qa-page {
  line-height: 1.6;
}
.intro {
  color: #aaa;
  font-size: 14px;
  line-height: 1.6;
  max-width: 640px;
}
.inline-link {
  color: #ddd;
  font-size: 14px;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.inline-link:hover {
  color: #fff;
}
.section-title {
  font-size: 1.1rem;
  font-weight: 650;
  color: #fff;
  margin-bottom: 10px;
}
.ask {
  border: 1px solid rgba(255, 255, 255, 0.15);
  border-radius: 6px;
  padding: 16px;
}
</style>
