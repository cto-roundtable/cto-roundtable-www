<template>
  <article class="qt" :class="{ withdrawn: thread.withdrawnAt }">
    <div class="d-flex align-center flex-wrap mb-1" style="gap: 8px;">
      <component
        :is="place.to ? NuxtLink : 'span'"
        v-if="showPlace"
        :to="place.to ?? undefined"
        class="place-chip"
        :class="{ linked: place.to }"
      >
        <v-icon size="14" class="mr-1">{{ placeIcon }}</v-icon>{{ t(place.key, place.params) }}
      </component>
      <span v-if="showStatus" class="status" :class="`status-${status}`">{{ t(`invest.questions.status.${status}`) }}</span>
      <span class="meta">{{ byline }}</span>
    </div>
    <blockquote v-if="thread.quote" class="quote">{{ thread.quote }}</blockquote>
    <p class="q-body">{{ thread.body }}</p>
    <div v-for="r in thread.replies" :key="r.id" class="reply">
      <p class="meta reply-by mb-1">{{ t('invest.questions.committee') }} · {{ formatDate(r.createdAt, 'short') }}</p>
      <p class="q-body">{{ r.body }}</p>
    </div>
    <div class="d-flex align-center flex-wrap" style="gap: 12px;">
      <NuxtLink v-if="thread.faqItem" :to="`/member/invest/${slug}/faq#faq-${thread.faqItem.id}`" class="faq-link">
        <v-icon size="14">mdi-book-open-variant</v-icon> {{ t('invest.questions.inFaq') }}
      </NuxtLink>
      <v-btn
        v-if="thread.mine && !thread.withdrawnAt"
        size="small"
        variant="text"
        class="px-0"
        :loading="busy"
        @click="emit('withdraw', thread.id)"
      >
        {{ t('invest.comments.withdraw') }}
      </v-btn>
    </div>
  </article>
</template>

<script setup lang="ts">
// One question thread as a member sees it: where it was asked (a chip that links back
// there), how far it has come, the question and the committee's answers, and "I FAQ-en"
// when an FAQ item was made of it. A reply is always "the committee", never a name.
import type { QuestionThread } from '~/composables/useOfferingQuestions'

const props = defineProps<{
  thread: QuestionThread
  slug: string
  showPlace?: boolean
  showStatus?: boolean
  busy?: boolean
}>()
const emit = defineEmits<{ withdraw: [id: string] }>()

const NuxtLink = resolveComponent('NuxtLink')
const { t } = useI18n()
const { formatDate } = useLocaleDate()

const place = computed(() => placeLabel(props.slug, props.thread))
const status = computed(() => threadStatus(props.thread))
const placeIcon = computed(
  () =>
    ({
      slide: 'mdi-presentation',
      document: 'mdi-presentation',
      faq: 'mdi-book-open-variant',
      general: 'mdi-forum-outline',
    })[props.thread.place.kind],
)
const byline = computed(() => {
  const date = formatDate(props.thread.createdAt, 'short')
  return props.thread.author ? `${props.thread.author.name} · ${date}` : date
})
</script>

<style scoped>
.qt {
  border-top: 1px solid rgba(255, 255, 255, 0.1);
  padding: 14px 0 10px;
}
.meta {
  color: #999;
  font-size: 13px;
}
.place-chip {
  display: inline-flex;
  align-items: center;
  font-size: 12px;
  color: #ccc;
  border: 1px solid rgba(255, 255, 255, 0.25);
  border-radius: 12px;
  padding: 1px 9px;
  text-decoration: none;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.place-chip.linked:hover {
  color: #fff;
  border-color: #fff;
}
.status {
  font-size: 12px;
  font-weight: 600;
}
.status-waiting {
  color: #ffcc80;
}
.status-answered,
.status-shared {
  color: #81c784;
}
.status-faq {
  color: #90caf9;
}
.status-withdrawn {
  color: #888;
}
.q-body {
  color: #ddd;
  font-size: 14px;
  line-height: 1.55;
  white-space: pre-wrap;
  margin-bottom: 4px;
}
.withdrawn > .q-body {
  color: #777;
  text-decoration: line-through;
}
.quote {
  color: #aaa;
  font-size: 13px;
  font-style: italic;
  border-left: 2px solid rgba(255, 255, 255, 0.25);
  padding-left: 10px;
  margin: 4px 0 8px;
}
.reply {
  margin: 8px 0 6px 10px;
  padding-left: 12px;
  border-left: 2px solid rgba(129, 199, 132, 0.5);
}
.reply-by {
  color: #ccc;
  font-weight: 600;
}
.faq-link {
  color: #90caf9;
  font-size: 13px;
  text-decoration: none;
}
.faq-link:hover {
  text-decoration: underline;
}
</style>
