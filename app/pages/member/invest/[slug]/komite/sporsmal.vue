<template>
  <div class="inbox-page text-left">
    <div v-if="!qs.loaded.value" class="text-center py-8"><v-progress-circular indeterminate color="white" /></div>
    <v-alert v-else-if="qs.failed.value || !qs.canReply.value" type="warning" variant="outlined">{{ t('invest.notFound') }}</v-alert>

    <template v-else-if="qs.offering.value">
      <header class="mb-4">
        <h1 class="font-weight-bold mb-2" style="font-size: 1.6rem;">{{ t('invest.inbox.title') }}</h1>
        <p class="intro">{{ t('invest.inbox.intro', { name: qs.offering.value.name }) }}</p>
      </header>

      <v-tabs v-model="tab" color="white" class="mb-4" density="comfortable">
        <v-tab value="questions">
          {{ t('invest.inbox.tabQuestions') }}
          <span v-if="waiting" class="badge">{{ waiting }}</span>
        </v-tab>
        <v-tab value="faq">{{ t('invest.inbox.tabFaq') }} ({{ faq.items.value.length }})</v-tab>
      </v-tabs>

      <template v-if="tab === 'questions'">
        <v-chip-group v-model="filter" mandatory selected-class="on" class="mb-3">
          <v-chip v-for="f in filters" :key="f" :value="f" variant="outlined" size="small" class="opt">
            {{ t(`invest.inbox.filter.${f}`) }} ({{ countFor(f) }})
          </v-chip>
        </v-chip-group>
        <v-alert v-if="error" type="warning" variant="outlined" density="compact" class="mb-3 text-left">{{ error }}</v-alert>
        <p v-if="!shown.length" class="intro">{{ t('invest.inbox.empty') }}</p>
        <InvestInboxThread
          v-for="th in shown"
          :id="`thread-${th.id}`"
          :key="th.id"
          :thread="th"
          :slug="slug"
          :busy="busy"
          @reply="reply"
          @set-public="(id, v) => run(id, () => qs.setPublic(id, v))"
          @withdraw="(id) => run(`w-${id}`, () => qs.withdraw(id))"
          @promote="openPromote"
        />
      </template>

      <InvestFaqManager
        v-else
        :faq="faq"
        :threads="qs.threads.value"
        :slug="slug"
        @create="openNew"
        @edit="openEdit"
      />

      <InvestFaqItemDialog
        :open="dialog.open"
        :mode="dialog.mode"
        :title="dialog.title"
        :intro="dialog.intro"
        :sections="faq.sections.value"
        :initial="dialog.initial"
        :submit="saveDialog"
        :error-text="faq.errorText"
        @close="dialog.open = false"
      />
      <v-snackbar v-model="saved" timeout="2500" color="success">{{ t('invest.inbox.promoted') }}</v-snackbar>
    </template>
  </div>
</template>

<script setup lang="ts">
// The committee's question inbox for an offering (Snorre 2026-12-04): every thread from
// every place with names, filtered (waiting for an answer by default), each with a reply
// box (privat / for alle) and "Legg i FAQ-en" (the question and the latest reply prefilled,
// saved as a published FAQ item that points back at the thread). The FAQ tab edits,
// orders, publishes and retires the items. Committee only: the API answers anyone else
// with the 404 (GET .../questions gives a member only their own and the shared ones, and
// this page shows nothing without canReply).
import type { FaqItem, QuestionThread } from '~/composables/useOfferingQuestions'
import type { InboxFilter } from '~/utils/investQuestions'

definePageMeta({ layout: 'member' })

const { t } = useI18n()
const route = useRoute()
const { session, checked } = useAuthSession()
const slug = computed(() => String(route.params.slug))
const qs = useOfferingQuestions(slug)
const faq = useOfferingQuestions(slug, 'faq')

const tab = ref<'questions' | 'faq'>(route.query.tab === 'faq' ? 'faq' : 'questions')
const filters = INBOX_FILTERS
const filter = ref<InboxFilter>('waiting')
const busy = ref<string | null>(null)
const error = ref('')
const saved = ref(false)

const newestFirst = (list: QuestionThread[]) => [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
const shown = computed(() => newestFirst(qs.threads.value.filter((th) => inInbox(th, filter.value))))
const countFor = (f: InboxFilter) => qs.threads.value.filter((th) => inInbox(th, f)).length
const waiting = computed(() => countFor('waiting'))

async function run(key: string, fn: () => Promise<unknown>) {
  error.value = ''
  busy.value = key
  try {
    await fn()
  } catch (e) {
    error.value = qs.errorText(e)
  } finally {
    busy.value = null
  }
}

function reply(id: string, body: string, isPublic: boolean, done: () => void) {
  return run(`reply-${id}`, async () => {
    await qs.reply(id, body, isPublic)
    done()
  })
}

const dialog = reactive({
  open: false,
  mode: 'new' as 'promote' | 'new' | 'edit',
  title: '',
  intro: '' as string | undefined,
  initial: { section: '', question: '', answer: '' },
  target: null as string | null,
})

function openPromote(th: QuestionThread) {
  const replies = th.replies.filter((r) => !r.withdrawnAt).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  Object.assign(dialog, {
    open: true,
    mode: 'promote',
    title: t('invest.inbox.promoteTitle'),
    intro: t('invest.inbox.promoteIntro'),
    initial: {
      section:
        th.place.kind === 'faq' ? (faq.items.value.find((it) => it.id === th.place.faqItemId)?.section ?? '') : '',
      question: th.body.replace(/\s+/g, ' ').trim().slice(0, 300),
      answer: (replies[replies.length - 1]?.body ?? '').slice(0, 4000),
    },
    target: th.id,
  })
}
function openNew() {
  Object.assign(dialog, {
    open: true,
    mode: 'new',
    title: t('invest.inbox.newItem'),
    intro: undefined,
    initial: { section: faq.sections.value[0] ?? '', question: '', answer: '' },
    target: null,
  })
}
function openEdit(it: FaqItem) {
  Object.assign(dialog, {
    open: true,
    mode: 'edit',
    title: t('invest.inbox.edit'),
    intro: undefined,
    initial: { section: it.section, question: it.question, answer: it.answer },
    target: it.id,
  })
}

async function saveDialog(
  values: { section: string; question: string; answer: string },
  status?: 'draft' | 'published',
) {
  if (dialog.mode === 'promote' && dialog.target) {
    await qs.promote(dialog.target, { ...values, status: status ?? 'published' })
    await faq.load()
    saved.value = true
  } else if (dialog.mode === 'new') {
    await faq.createItem({ ...values, status: status ?? 'draft' })
  } else if (dialog.target) {
    await faq.updateItem(dialog.target, values)
  }
}

watch(
  () => checked.value && session.value.authenticated,
  (ok) => {
    if (ok && !qs.loaded.value) {
      qs.load()
      faq.load()
    }
  },
  { immediate: true },
)
</script>

<style scoped>
.inbox-page {
  line-height: 1.6;
}
.intro {
  color: #aaa;
  font-size: 14px;
  line-height: 1.6;
  max-width: 680px;
}
.badge {
  background: #ffcc80;
  color: #111;
  border-radius: 10px;
  font-size: 11px;
  font-weight: 700;
  padding: 0 7px;
  margin-left: 6px;
}
.opt {
  color: #bbb !important;
}
.on {
  background: #fff !important;
  color: #111 !important;
}
</style>
