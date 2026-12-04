<template>
  <form class="qc" @submit.prevent="submit">
    <v-textarea
      ref="input"
      v-model="draft"
      :label="label"
      rows="2"
      auto-grow
      variant="outlined"
      density="comfortable"
      hide-details="auto"
      theme="dark"
      maxlength="4000"
    />
    <div class="d-flex align-center flex-wrap mt-2" style="gap: 6px;">
      <span class="meta mr-1">{{ t('invest.comments.visibilityLabel') }}</span>
      <v-chip-group v-model="visibility" mandatory selected-class="qc-on">
        <v-chip v-for="v in visibilities" :key="v" :value="v" variant="outlined" size="small" class="qc-opt">
          {{ t(`invest.comments.visibility.${v}`) }}
        </v-chip>
      </v-chip-group>
    </div>
    <p class="meta mb-2">{{ hint }}</p>
    <div class="d-flex align-center flex-wrap" style="gap: 10px;">
      <v-btn type="submit" size="small" :loading="sending" :disabled="!draft.trim()" class="qc-send">
        {{ t('invest.questions.submit') }}
      </v-btn>
      <v-btn v-if="cancellable" size="small" variant="text" @click="emit('cancel')">{{ t('invest.inbox.cancel') }}</v-btn>
      <span v-if="sent" class="ok-note">{{ t('invest.questions.sent') }}</span>
    </div>
    <v-alert v-if="error" type="warning" variant="outlined" density="compact" class="mt-2 text-left">{{ error }}</v-alert>
  </form>
</template>

<script setup lang="ts">
// A question box: the text and who sees it ("bare komiteen", the default, or "alle").
// Every new question starts at the default: "alle" chosen once does not carry over.
// The page gives it the send; the server decides the rest.
import type { CommentVisibility } from '~/composables/useDocumentComments'

const props = defineProps<{
  label: string
  defaultVisibility: CommentVisibility
  publicShowsAuthor: boolean
  send: (input: { body: string; visibility: CommentVisibility }) => Promise<unknown>
  errorText: (e: unknown) => string
  cancellable?: boolean
  autofocus?: boolean
}>()
const emit = defineEmits<{ cancel: []; sent: [] }>()

const { t } = useI18n()
const visibilities = ['committee', 'all'] as const
const visibility = ref<CommentVisibility>(props.defaultVisibility)
const draft = ref('')
const sending = ref(false)
const sent = ref(false)
const error = ref('')
const input = ref<{ focus: () => void } | null>(null)

onMounted(() => {
  if (props.autofocus) nextTick(() => input.value?.focus())
})

const hint = computed(() => {
  if (visibility.value === 'committee') return t('invest.comments.visibilityHint.committee')
  return props.publicShowsAuthor
    ? t('invest.comments.visibilityHint.allNamed')
    : t('invest.comments.visibilityHint.allAnonymous')
})

async function submit() {
  error.value = ''
  sent.value = false
  sending.value = true
  try {
    await props.send({ body: draft.value, visibility: visibility.value })
    draft.value = ''
    visibility.value = props.defaultVisibility
    sent.value = true
    emit('sent')
  } catch (e) {
    error.value = props.errorText(e)
  } finally {
    sending.value = false
  }
}
</script>

<style scoped>
.meta {
  color: #999;
  font-size: 13px;
}
.ok-note {
  color: #81c784;
  font-size: 13px;
}
.qc-opt {
  color: #bbb !important;
}
.qc-on {
  background: #fff !important;
  color: #111 !important;
}
.qc-send {
  background-color: white !important;
  color: #111 !important;
}
</style>
