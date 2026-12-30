<template>
  <section class="signed-minutes" data-test="signed-minutes">
    <h2 class="title">Signert protokoll</h2>

    <p v-if="loading" class="muted">Henter …</p>
    <p v-else-if="error" class="error">{{ error }}</p>

    <template v-else>
      <div v-if="current" class="card">
        <p v-for="s in current.signatures" :key="s.personId" class="line">
          {{ s.signerName }}
          <span class="muted">
            ({{ s.role === 'chair' ? 'møteleder, ' : '' }}{{ signingMethodLabel(s.method) }}, {{ formatDate(s.signedAt) }})
          </span>
        </p>
        <p v-if="!current.matchesCurrentReferat" class="warning">
          Teksten på denne siden er endret etter at den signerte protokollen ble lagt inn. Den signerte gjelder.
        </p>
        <div class="actions">
          <a class="link-btn" :href="pdfUrl(current.id)" target="_blank" rel="noopener">Åpne signert PDF</a>
          <button type="button" class="link-btn" :disabled="verifying" @click="verify(current.id)">
            {{ verifying ? 'Sjekker …' : 'Sjekk at filen er uendret' }}
          </button>
          <span v-if="verdict" class="small" :class="verdict === 'ok' ? 'ok' : 'error'">
            {{ verdict === 'ok' ? 'Filen er uendret.' : verdict === 'changed' ? 'Avvik: filen er ikke den som ble lagt inn.' : 'Fikk ikke sjekket filen.' }}
          </span>
          <button v-if="!replacing" type="button" class="link-btn" @click="replacing = true">Bytt fil</button>
        </div>
      </div>

      <p v-else-if="!hasMinutes" class="muted">Den signerte filen kan legges inn når protokollen ligger på siden.</p>
      <p v-else class="muted">Ikke lagt inn ennå.</p>

      <form v-if="hasMinutes && (!current || replacing)" class="form" @submit.prevent="upload">
        <label class="field wide">
          <span class="label">Signert PDF</span>
          <input type="file" accept="application/pdf,.pdf" @change="pick">
        </label>
        <label class="field">
          <span class="label">Signert med</span>
          <select v-model="method" class="input">
            <option value="mobai">Mobai</option>
            <option value="bankid">BankID</option>
            <option value="manual">Annet</option>
          </select>
        </label>
        <div v-for="row in signers" :key="row.role" class="pair">
          <label class="field">
            <span class="label">{{ row.role === 'chair' ? 'Møteleder' : 'Signerte også' }}</span>
            <select v-model="row.personId" class="input">
              <option value="" disabled>Velg</option>
              <option v-for="m in members" :key="m.id" :value="m.id">{{ m.name }}</option>
            </select>
          </label>
          <label class="field">
            <span class="label">Dato</span>
            <input v-model="row.signedAt" type="date" class="input">
          </label>
        </div>
        <div class="actions">
          <button type="submit" class="btn" :disabled="!ready || uploading">
            {{ uploading ? 'Laster opp …' : 'Legg inn signert protokoll' }}
          </button>
          <button v-if="replacing" type="button" class="link-btn" @click="replacing = false">Avbryt</button>
        </div>
        <p v-if="replacing" class="muted small">Den gamle filen beholdes i arkivet som erstattet.</p>
        <p v-if="uploadError" class="error small">{{ uploadError }}</p>
      </form>

      <p v-if="replaced.length" class="muted small">
        Erstattet:
        <template v-for="(p, i) in replaced" :key="p.id">
          <template v-if="i">, </template><a class="link-btn" :href="pdfUrl(p.id)" target="_blank" rel="noopener">versjon {{ p.version }}</a>
        </template>
      </p>
    </template>
  </section>
</template>

<script setup lang="ts">
interface Signature {
  personId: string
  role: 'chair' | 'member'
  method: string
  signedAt: string
  signerName: string
}

interface SignedMinutes {
  id: string
  version: number
  supersededAt: string | null
  matchesCurrentReferat: boolean
  signatures: Signature[]
}

const props = defineProps<{ slug: string; hasMinutes: boolean }>()

const loading = ref(true)
const error = ref('')
const versions = ref<SignedMinutes[]>([])
const members = ref<{ id: string; name: string }[]>([])
const replacing = ref(false)
const uploading = ref(false)
const uploadError = ref('')
const verifying = ref(false)
const verdict = ref<'' | 'ok' | 'changed' | 'failed'>('')
const file = ref<File | null>(null)
const method = ref('mobai')
const today = new Date().toISOString().slice(0, 10)
// Nobody is preselected: who signed is a statement of fact, not a default.
const signers = ref([
  { role: 'chair' as const, personId: '', signedAt: today },
  { role: 'member' as const, personId: '', signedAt: today },
])

const current = computed(() => versions.value.find((p) => !p.supersededAt) ?? null)
const replaced = computed(() => versions.value.filter((p) => p.supersededAt))
const ready = computed(() => {
  const [a, b] = signers.value
  return !!file.value && !!a?.personId && !!b?.personId && a.personId !== b.personId && !!a.signedAt && !!b.signedAt
})

const pdfUrl = (id: string) => `/api/member/board/protocols/${id}/pdf?signed=1`

function formatDate(value: string): string {
  return new Date(value).toLocaleDateString('nb-NO', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Europe/Oslo',
  })
}

function pick(event: Event) {
  file.value = (event.target as HTMLInputElement).files?.[0] ?? null
  uploadError.value = ''
}

async function load() {
  try {
    const [list, board] = await Promise.all([
      $fetch<{ protocols: SignedMinutes[]; reason?: string }>(`/api/member/board/meetings/${props.slug}/protocols`),
      $fetch<{ members: { id: string; name: string }[] }>('/api/member/board/members'),
    ])
    versions.value = list.protocols
    members.value = board.members
    error.value = list.reason ?? ''
  } catch (e: any) {
    error.value = e?.data?.message || 'Klarte ikke å hente den signerte protokollen.'
  } finally {
    loading.value = false
  }
}

async function upload() {
  if (!file.value || !ready.value) return
  uploading.value = true
  uploadError.value = ''
  const body = new FormData()
  body.append('file', file.value)
  body.append('signatures', JSON.stringify(signers.value))
  body.append('method', method.value)
  try {
    await $fetch(`/api/member/board/meetings/${props.slug}/signed-minutes`, { method: 'POST', body })
    file.value = null
    replacing.value = false
    verdict.value = ''
    await load()
  } catch (e: any) {
    uploadError.value = e?.data?.message || 'Klarte ikke å legge inn filen.'
  } finally {
    uploading.value = false
  }
}

async function verify(id: string) {
  verifying.value = true
  try {
    const result = await $fetch<{ ok: boolean }>(`/api/member/board/protocols/${id}/verify`)
    verdict.value = result.ok ? 'ok' : 'changed'
  } catch {
    verdict.value = 'failed'
  } finally {
    verifying.value = false
  }
}

onMounted(load)
</script>

<style scoped>
.signed-minutes {
  border-top: 1px solid rgba(255, 255, 255, 0.12);
  margin-top: 32px;
  padding-top: 20px;
}

.title {
  font-size: 1.1rem;
  font-weight: 600;
  margin: 0 0 12px;
}

.card {
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 6px;
  margin-bottom: 12px;
  padding: 14px 16px;
}

.line {
  font-size: 14px;
  margin: 0 0 4px;
}

.form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 12px 0;
  max-width: 480px;
}

.pair {
  display: grid;
  gap: 12px;
  grid-template-columns: 1fr 150px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.label {
  color: #888;
  font-size: 12px;
}

.input {
  background: #1a1a1a;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 4px;
  color: #fff;
  color-scheme: dark;
  font-size: 13px;
  padding: 6px 8px;
  width: 100%;
}

.actions {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  margin-top: 10px;
}

.btn {
  background: none;
  border: 1px solid rgba(255, 255, 255, 0.3);
  border-radius: 4px;
  color: #fff;
  cursor: pointer;
  font-size: 13px;
  padding: 6px 12px;
}

.btn:disabled {
  cursor: default;
  opacity: 0.5;
}

.link-btn {
  background: none;
  border: none;
  color: #8ab4f8;
  cursor: pointer;
  font-size: 13px;
  padding: 0;
  text-decoration: none;
}

.link-btn:hover:not(:disabled) {
  text-decoration: underline;
}

.muted {
  color: #888;
  font-size: 13px;
}

.small {
  font-size: 12px;
}

.warning {
  color: #e8c36a;
  font-size: 13px;
}

.error {
  color: #ff8a80;
}

.ok {
  color: #8fdca8;
}
</style>
