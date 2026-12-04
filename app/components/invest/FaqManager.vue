<template>
  <section>
    <div class="d-flex align-center flex-wrap mb-3" style="gap: 12px;">
      <p class="meta mb-0 flex-grow-1">{{ t('invest.inbox.faqIntro') }}</p>
      <v-btn size="small" prepend-icon="mdi-plus" class="primary-btn" @click="emit('create')">{{ t('invest.inbox.newItem') }}</v-btn>
    </div>
    <v-alert v-if="error" type="warning" variant="outlined" density="compact" class="mb-3 text-left">{{ error }}</v-alert>
    <p v-if="!groups.length" class="meta">{{ t('invest.faq.empty') }}</p>

    <div v-for="g in groups" :key="g.section" class="mb-6">
      <h3 class="section-title">{{ g.section }}</h3>
      <article v-for="(it, i) in g.items" :id="`manage-${it.id}`" :key="it.id" class="fm-item" :class="`st-${it.status}`">
        <div class="d-flex align-start" style="gap: 8px;">
          <div class="flex-grow-1">
            <p class="fm-q mb-1">
              <NuxtLink v-if="it.status === 'published'" :to="`/member/invest/${slug}/faq#faq-${it.id}`" class="fm-q-link">{{ it.question }}</NuxtLink>
              <template v-else>{{ it.question }}</template>
            </p>
            <p class="meta mb-1">
              <span :class="`chip-${it.status}`">{{ t(`invest.inbox.status.${it.status}`) }}</span>
              · {{ t('invest.inbox.threadsOn', threadCount(it.id)) }}
              <span v-if="waitingCount(it.id)" class="waiting"> · {{ t('invest.inbox.waitingOn', { n: waitingCount(it.id) }) }}</span>
            </p>
            <p v-if="it.origin?.length" class="meta mb-0 origin">
              {{ t('invest.inbox.origin') }}:
              <template v-for="(o, k) in it.origin" :key="k">
                <span>{{ k ? ' · ' : '' }}{{ t(`invest.inbox.originKind.${o.kind}`) }}: {{ o.label }}{{ o.date ? ` (${o.date})` : '' }}</span>
              </template>
            </p>
          </div>
          <div class="d-flex flex-column">
            <v-btn icon="mdi-arrow-up" size="x-small" variant="text" :disabled="i === 0 || !!busy" :aria-label="t('invest.inbox.moveUp')" @click="move(it.id, 'up')" />
            <v-btn icon="mdi-arrow-down" size="x-small" variant="text" :disabled="i === g.items.length - 1 || !!busy" :aria-label="t('invest.inbox.moveDown')" @click="move(it.id, 'down')" />
          </div>
        </div>
        <div class="d-flex flex-wrap mt-1" style="gap: 4px 14px;">
          <v-btn size="small" variant="text" class="px-0" @click="emit('edit', it)">{{ t('invest.inbox.edit') }}</v-btn>
          <v-btn v-if="it.status !== 'published'" size="small" variant="text" class="px-0" :loading="busy === it.id + 'published'" @click="setStatus(it.id, 'published')">
            {{ t('invest.inbox.setPublished') }}
          </v-btn>
          <v-btn v-if="it.status === 'published'" size="small" variant="text" class="px-0" :loading="busy === it.id + 'draft'" @click="setStatus(it.id, 'draft')">
            {{ t('invest.inbox.setDraft') }}
          </v-btn>
          <v-btn v-if="it.status !== 'retired'" size="small" variant="text" class="px-0" :loading="busy === it.id + 'retired'" @click="setStatus(it.id, 'retired')">
            {{ t('invest.inbox.setRetired') }}
          </v-btn>
        </div>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
// The committee's FAQ tab: every item by section in the order members see, with its
// status, where it came from, and how many question threads hang on it (asked on it, or
// the one it was made from). Edit, move within a section, publish, back to draft, retire
// (never delete). "Nytt punkt" and "Rediger" open the page's dialog.
import type { FaqItem, OfferingQuestions, QuestionThread } from '~/composables/useOfferingQuestions'

const props = defineProps<{ faq: OfferingQuestions; threads: QuestionThread[]; slug: string }>()
const emit = defineEmits<{ create: []; edit: [item: FaqItem] }>()

const { t } = useI18n()
const busy = ref<string | null>(null)
const error = ref('')
const groups = computed(() => bySection(props.faq.items.value))

function on(itemId: string) {
  const it = props.faq.items.value.find((x) => x.id === itemId)
  return props.threads.filter((th) => !th.withdrawnAt && (th.place.faqItemId === itemId || th.id === it?.fromThreadId))
}
const threadCount = (id: string) => on(id).length
const waitingCount = (id: string) => on(id).filter((th) => threadStatus(th) === 'waiting').length

async function run(key: string, fn: () => Promise<unknown>) {
  error.value = ''
  busy.value = key
  try {
    await fn()
  } catch (e) {
    error.value = props.faq.errorText(e)
  } finally {
    busy.value = null
  }
}
const move = (id: string, dir: 'up' | 'down') => run(id + dir, () => props.faq.moveItem(id, dir))
const setStatus = (id: string, status: 'draft' | 'published' | 'retired') =>
  run(id + status, () => props.faq.updateItem(id, { status }))
</script>

<style scoped>
.meta {
  color: #999;
  font-size: 13px;
}
.section-title {
  font-size: 1rem;
  font-weight: 650;
  color: #fff;
  margin-bottom: 6px;
}
.fm-item {
  border-top: 1px solid rgba(255, 255, 255, 0.1);
  padding: 10px 0 6px;
}
.fm-q {
  color: #fff;
  font-weight: 600;
  font-size: 14px;
}
.fm-q-link {
  color: #fff;
  text-decoration: none;
}
.fm-q-link:hover {
  text-decoration: underline;
}
.st-retired .fm-q {
  color: #888;
  text-decoration: line-through;
}
.chip-published {
  color: #81c784;
  font-weight: 600;
}
.chip-draft {
  color: #ffcc80;
  font-weight: 600;
}
.chip-retired {
  color: #888;
  font-weight: 600;
}
.waiting {
  color: #ffcc80;
}
.origin {
  font-size: 12px;
}
.primary-btn {
  background-color: white !important;
  color: #111 !important;
}
</style>
