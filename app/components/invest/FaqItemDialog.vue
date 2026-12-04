<template>
  <v-dialog :model-value="open" max-width="640" scrollable theme="dark" @update:model-value="(v) => !v && emit('close')">
    <v-card class="pa-2" color="#1c1c1c" variant="flat">
      <v-card-title class="text-wrap">{{ title }}</v-card-title>
      <v-card-text>
        <p v-if="intro" class="meta mb-4">{{ intro }}</p>
        <v-combobox
          v-model="form.section"
          :items="sections"
          :label="t('invest.inbox.section')"
          :hint="t('invest.inbox.newSectionName')"
          variant="outlined"
          density="comfortable"
          class="mb-3"
          maxlength="80"
        />
        <v-textarea
          v-model="form.question"
          :label="t('invest.inbox.question')"
          rows="2"
          auto-grow
          counter="300"
          variant="outlined"
          density="comfortable"
          class="mb-3"
        />
        <v-textarea
          v-model="form.answer"
          :label="t('invest.inbox.answer')"
          :hint="t('invest.inbox.answerHint')"
          persistent-hint
          rows="6"
          auto-grow
          counter="4000"
          variant="outlined"
          density="comfortable"
        />
        <v-alert v-if="error" type="warning" variant="outlined" density="compact" class="mt-3 text-left">{{ error }}</v-alert>
      </v-card-text>
      <v-card-actions class="flex-wrap" style="gap: 8px;">
        <v-spacer />
        <v-btn variant="text" @click="emit('close')">{{ t('invest.inbox.cancel') }}</v-btn>
        <template v-if="mode === 'edit'">
          <v-btn :loading="saving" :disabled="!valid" class="primary-btn" @click="save()">{{ t('invest.inbox.save') }}</v-btn>
        </template>
        <template v-else>
          <v-btn variant="outlined" :loading="saving === 'draft'" :disabled="!valid" @click="save('draft')">
            {{ t('invest.inbox.saveDraft') }}
          </v-btn>
          <v-btn :loading="saving === 'published'" :disabled="!valid" class="primary-btn" @click="save('published')">
            {{ t('invest.inbox.publish') }}
          </v-btn>
        </template>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
// The committee's FAQ item form, for "Legg i FAQ-en" (prefilled from the thread), "Nytt
// punkt" and "Rediger". The section is one of the existing ones or a new name. The page
// does the saving; the server checks the same limits (server/utils/investFaqRules.ts).
const props = defineProps<{
  open: boolean
  mode: 'promote' | 'new' | 'edit'
  title: string
  intro?: string
  sections: string[]
  initial: { section: string; question: string; answer: string }
  submit: (
    values: { section: string; question: string; answer: string },
    status?: 'draft' | 'published',
  ) => Promise<void>
  errorText: (e: unknown) => string
}>()
const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const form = ref({ ...props.initial })
const saving = ref<false | true | 'draft' | 'published'>(false)
const error = ref('')

watch(
  () => [props.open, props.initial] as const,
  ([open]) => {
    if (open) {
      form.value = { ...props.initial }
      error.value = ''
    }
  },
)

const valid = computed(
  () =>
    Boolean(form.value.section?.trim() && form.value.question.trim() && form.value.answer.trim()) &&
    form.value.question.length <= 300 &&
    form.value.answer.length <= 4000,
)

async function save(status?: 'draft' | 'published') {
  error.value = ''
  saving.value = status ?? true
  try {
    await props.submit({ ...form.value, section: String(form.value.section ?? '').trim() }, status)
    emit('close')
  } catch (e) {
    error.value = props.errorText(e)
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.meta {
  color: #aaa;
  font-size: 13px;
}
.primary-btn {
  background-color: white !important;
  color: #111 !important;
}
</style>
