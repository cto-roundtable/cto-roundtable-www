<template>
  <article class="it" :class="{ withdrawn: thread.withdrawnAt }">
    <div class="d-flex align-center flex-wrap mb-1" style="gap: 8px;">
      <component :is="place.to ? NuxtLink : 'span'" :to="place.to ?? undefined" class="place-chip" :class="{ linked: place.to }">
        {{ t(place.key, place.params) }}
      </component>
      <span class="status" :class="`status-${status}`">{{ t(`invest.questions.status.${status}`) }}</span>
    </div>
    <p class="meta mb-1">
      <strong class="asker">{{ thread.author?.name }}</strong> · {{ formatDate(thread.createdAt, 'short') }} ·
      <span :class="thread.visibility === 'all' ? 'vis-all' : ''">{{ t(`invest.inbox.visibleTo.${thread.visibility}`) }}</span>
    </p>
    <blockquote v-if="thread.quote" class="quote">{{ thread.quote }}</blockquote>
    <p class="q-body">{{ thread.body }}</p>

    <div v-for="r in thread.replies" :key="r.id" class="reply" :class="{ withdrawn: r.withdrawnAt }">
      <p class="meta reply-by mb-1">
        {{ r.author?.name ?? t('invest.questions.committee') }} · {{ formatDate(r.createdAt, 'short') }} ·
        <span :class="r.public ? 'vis-all' : ''">{{ r.public ? t('invest.comments.publicChip') : t('invest.comments.privateChip') }}</span>
      </p>
      <p class="q-body">{{ r.body }}</p>
      <div v-if="!r.withdrawnAt" class="d-flex flex-wrap" style="gap: 4px;">
        <v-btn size="small" variant="text" class="px-0 mr-3" :loading="busy === r.id" @click="emit('setPublic', r.id, !r.public)">
          {{ r.public ? t('invest.comments.makePrivate') : t('invest.comments.makePublic') }}
        </v-btn>
        <v-btn v-if="r.mine" size="small" variant="text" class="px-0" :loading="busy === `w-${r.id}`" @click="emit('withdraw', r.id)">
          {{ t('invest.comments.withdraw') }}
        </v-btn>
      </div>
      <p v-else class="meta">{{ t('invest.comments.withdrawn') }}</p>
    </div>

    <form v-if="!thread.withdrawnAt" class="reply-form" @submit.prevent="send">
      <v-textarea
        v-model="draft"
        :label="t('invest.questions.answerLabel')"
        rows="2"
        auto-grow
        variant="outlined"
        density="compact"
        hide-details
        theme="dark"
      />
      <div class="d-flex align-center flex-wrap" style="gap: 6px;">
        <v-chip-group v-model="forAll" mandatory selected-class="on">
          <v-chip :value="false" variant="outlined" size="small" class="opt">{{ t('invest.inbox.replyPrivate') }}</v-chip>
          <v-chip :value="true" variant="outlined" size="small" class="opt">{{ t('invest.inbox.replyAll') }}</v-chip>
        </v-chip-group>
      </div>
      <p class="meta mb-1">{{ forAll ? t('invest.inbox.replyHint.all') : t('invest.inbox.replyHint.private') }}</p>
      <div class="d-flex align-center flex-wrap" style="gap: 10px;">
        <v-btn type="submit" size="small" :loading="busy === `reply-${thread.id}`" :disabled="!draft.trim()" class="send">
          {{ t('invest.comments.replySubmit') }}
        </v-btn>
        <NuxtLink v-if="thread.faqItem" :to="`/member/invest/${slug}/faq#faq-${thread.faqItem.id}`" class="faq-link">
          <v-icon size="14">mdi-book-open-variant</v-icon> {{ t('invest.questions.inFaq') }}
          <span v-if="thread.faqItem.status && thread.faqItem.status !== 'published'">({{ t(`invest.inbox.status.${thread.faqItem.status}`) }})</span>
        </NuxtLink>
        <v-btn v-else size="small" variant="outlined" prepend-icon="mdi-book-plus-outline" @click="emit('promote', thread)">
          {{ t('invest.inbox.promote') }}
        </v-btn>
      </div>
    </form>
    <p v-else class="meta">{{ t('invest.comments.withdrawn') }}</p>
  </article>
</template>

<script setup lang="ts">
// One thread in the committee's inbox: where it was asked (linked), who asked and who sees
// it, every reply with its author and "for alle", a reply box (privat / for alle), and
// "Legg i FAQ-en". The page does the writing (useOfferingQuestions).
import type { QuestionThread } from '~/composables/useOfferingQuestions'

const props = defineProps<{ thread: QuestionThread; slug: string; busy: string | null }>()
const emit = defineEmits<{
  reply: [id: string, body: string, isPublic: boolean, done: () => void]
  setPublic: [replyId: string, value: boolean]
  withdraw: [id: string]
  promote: [thread: QuestionThread]
}>()

const NuxtLink = resolveComponent('NuxtLink')
const { t } = useI18n()
const { formatDate } = useLocaleDate()
const place = computed(() => placeLabel(props.slug, props.thread))
const status = computed(() => threadStatus(props.thread))
const draft = ref('')
// A question for everyone gets an answer for everyone, unless the committee says not.
const forAll = ref(props.thread.visibility === 'all')

function send() {
  emit('reply', props.thread.id, draft.value, forAll.value, () => {
    draft.value = ''
  })
}
</script>

<style scoped>
.it {
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 6px;
  padding: 12px 14px;
  margin-bottom: 12px;
  background: #161616;
}
.meta {
  color: #999;
  font-size: 13px;
}
.asker {
  color: #ddd;
}
.vis-all {
  color: #81c784;
}
.place-chip {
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
  font-weight: 600;
}
.reply-form {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.opt {
  color: #bbb !important;
}
.on {
  background: #fff !important;
  color: #111 !important;
}
.send {
  background-color: white !important;
  color: #111 !important;
}
.faq-link {
  color: #90caf9;
  font-size: 13px;
  text-decoration: none;
}
</style>
