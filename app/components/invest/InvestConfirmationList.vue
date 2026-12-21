<template>
  <section id="invest-confirmations" class="mb-10">
    <h2 class="section-title">{{ t('invest.confirmList.heading') }}</h2>
    <p class="muted mb-3">{{ t('invest.confirmList.intro') }}</p>

    <div v-if="data" class="totals mb-4">
      <div class="total">
        <p class="total-label">{{ t('invest.confirmList.totalConfirmed') }}</p>
        <p class="total-value">{{ confirmed.length }} / {{ data.rows.length }}</p>
        <p class="total-sub">{{ nok(confirmedNok) }}</p>
      </div>
      <div class="total">
        <p class="total-label">{{ t('invest.confirmList.totalComplete') }}</p>
        <p class="total-value">{{ complete }}</p>
      </div>
      <div class="total">
        <p class="total-label">{{ t('invest.confirmList.totalWaiting') }}</p>
        <p class="total-value">{{ data.rows.length - confirmed.length }}</p>
      </div>
    </div>

    <p v-if="data && !data.rows.length" class="muted">{{ t('invest.confirmList.empty') }}</p>

    <ul v-else-if="data" class="cards">
      <li v-for="(r, i) in data.rows" :key="`${r.name}-${i}`" class="row">
        <div class="d-flex flex-wrap align-center" style="gap: 6px 10px;">
          <span class="font-weight-bold">{{ r.name }}</span>
          <v-chip size="small" variant="outlined" :color="r.confirmed ? 'success' : undefined">
            {{ r.confirmed ? t('invest.confirmList.confirmed', { date: formatDate(r.committedAt, 'short') }) : t(`invest.committee.answer.${r.answer}`) }}
          </v-chip>
          <span class="nowrap">{{ nok(r.amountNok) }}</span>
          <span class="muted">{{ vehicleLine(r) }}</span>
          <v-chip v-if="r.country === 'SE'" size="x-small" variant="outlined">SE</v-chip>
          <v-chip v-if="r.boardRole" size="x-small" variant="outlined">{{ t(`invest.confirmList.board.${r.boardRole}`) }}</v-chip>
        </div>
        <div class="d-flex flex-wrap mt-1" style="gap: 6px;">
          <span v-if="!r.missing.length" class="ok">
            <v-icon size="14" color="#8fd19e">mdi-check</v-icon> {{ t('invest.confirmList.nothingMissing') }}
          </span>
          <v-chip v-for="m in r.missing" :key="m" size="x-small" color="warning" variant="outlined">
            {{ t(`invest.confirm.fields.${m}`) }}
          </v-chip>
          <span v-if="r.nationalId === 'registered'" class="ok">
            <v-icon size="14" color="#8fd19e">mdi-shield-check-outline</v-icon> {{ t('invest.confirmList.idRegistered') }}
          </span>
        </div>
      </li>
    </ul>

    <!-- The export that decrypts: Snorre only (the server says canExport), never the committee -->
    <v-card v-if="data?.canExport" variant="outlined" class="pa-4 mt-6 export">
      <p class="font-weight-bold mb-1">
        <v-icon size="18" class="mr-1">mdi-shield-lock-outline</v-icon>{{ t('invest.stiftelse.title') }}
      </p>
      <p class="muted mb-3">{{ t('invest.stiftelse.intro') }}</p>
      <v-btn :loading="exporting" variant="outlined" class="text-none" @click="download">
        {{ t('invest.stiftelse.download') }}
      </v-btn>
      <div v-if="needsReauth" class="mt-3">
        <p class="mb-2">{{ t('invest.stiftelse.reauth') }}</p>
        <v-btn :loading="steppingUp" variant="outlined" class="text-none" @click="stepUp">{{ t('invest.stiftelse.reauthPasskey') }}</v-btn>
      </div>
      <v-alert v-if="exportError" type="warning" variant="outlined" class="mt-3 text-left">{{ exportError }}</v-alert>
    </v-card>
  </section>
</template>

<script setup lang="ts">
// The committee's view of the confirmation step (ctori-4 formation): per yes, maybe and
// committed row, confirmed or not and which fields are missing. Field names only, from
// GET /api/member/invest/:slug/komite/confirmations (the 404 for anyone off the committee).
// The stiftelse export below is offered only when the server says this is the PII reader.
interface Row {
  name: string
  answer: string
  confirmed: boolean
  committedAt: string | null
  amountNok: number | null
  vehicle: string | null
  holding: string | null
  country: 'NO' | 'SE'
  boardRole: string | null
  missing: string[]
  nationalId: 'registered' | 'missing' | 'notNeeded'
}

const props = defineProps<{ slug: string }>()
const { t, te } = useI18n()
const { tag, formatDate } = useLocaleDate()
const { loginWithPasskey } = useAuthSession()

const data = ref<{ rows: Row[]; canExport: boolean } | null>(null)
const exporting = ref(false)
const exportError = ref('')
const needsReauth = ref(false)
const steppingUp = ref(false)

const confirmed = computed(() => data.value?.rows.filter((r) => r.confirmed) ?? [])
const confirmedNok = computed(() => confirmed.value.reduce((a, r) => a + (r.amountNok ?? 0), 0))
const complete = computed(() => confirmed.value.filter((r) => !r.missing.length).length)

function nok(value: number | null | undefined): string {
  if (!value) return ''
  return new Intl.NumberFormat(tag.value, { style: 'currency', currency: 'NOK', maximumFractionDigits: 0 }).format(
    value,
  )
}
function vehicleLine(r: Row): string {
  if (r.vehicle === 'holding')
    return r.holding ? t('invest.confirmList.via', { holding: r.holding }) : t('invest.confirm.vehicleHolding')
  if (r.vehicle === 'personal') return t('invest.confirm.vehiclePersonal')
  return ''
}

async function download() {
  exporting.value = true
  exportError.value = ''
  try {
    const blob = await $fetch<Blob>(`/api/member/invest/${props.slug}/komite/stiftelse?format=csv`, {
      responseType: 'blob',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `stiftelse-${props.slug}.csv`
    a.click()
    URL.revokeObjectURL(url)
    needsReauth.value = false
  } catch (err: any) {
    if (err?.data?.data?.code === 'reauth' || err?.data?.code === 'reauth') needsReauth.value = true
    else {
      const key = err?.data?.message
      exportError.value = key && te(key) ? t(key) : t('invest.errors.unknown')
    }
  } finally {
    exporting.value = false
  }
}

async function stepUp() {
  steppingUp.value = true
  try {
    if (await loginWithPasskey()) {
      needsReauth.value = false
      await download()
    }
  } finally {
    steppingUp.value = false
  }
}

onMounted(async () => {
  try {
    data.value = await $fetch(`/api/member/invest/${props.slug}/komite/confirmations`)
  } catch {
    data.value = null
  }
})
</script>

<style scoped>
.section-title {
  font-size: 1.2rem;
  font-weight: 700;
  color: #fff;
  margin-bottom: 0.75rem;
}
.muted {
  color: #999;
  font-size: 13px;
}
.ok {
  color: #cfe9d6;
  font-size: 12px;
}
.nowrap {
  white-space: nowrap;
}
.totals {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  max-width: 560px;
}
.total {
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 4px;
  padding: 10px 14px;
}
.total p {
  margin: 0;
}
.total-label {
  color: #aaa;
  font-size: 13px;
}
.total-value {
  color: #fff;
  font-size: 1.6rem;
  font-weight: 700;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
}
.total-sub {
  color: #ccc;
  font-size: 13px;
}
.cards {
  list-style: none;
  padding: 0;
  margin: 0;
}
.row {
  border-bottom: 1px solid rgba(255, 255, 255, 0.12);
  padding: 10px 0;
  color: #fff;
  font-size: 14px;
}
.export {
  max-width: 640px;
  color: #fff;
}
</style>
