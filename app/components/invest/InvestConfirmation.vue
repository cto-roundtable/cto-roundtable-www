<template>
  <section v-if="view && view.visible && view.eligible" id="bekreft" class="mb-8">
    <h2 class="section-title">{{ t('invest.confirm.heading') }}</h2>

    <v-alert v-if="view.preview || !view.open" type="info" variant="outlined" class="mb-4 text-left">
      {{ t('invest.confirm.preview') }}
    </v-alert>

    <!-- Bound: said back, and only what is still missing below -->
    <v-alert v-if="committed" id="invest-confirmed" type="success" variant="tonal" icon="mdi-check-decagram" class="mb-4 text-left">
      <p class="font-weight-bold mb-1">{{ t('invest.confirm.doneTitle') }}</p>
      <p class="mb-0">{{ doneText }}</p>
      <p v-if="view.nationalId" class="mb-0 mt-2">
        <v-icon size="16">mdi-shield-check-outline</v-icon>
        {{
          savedIdEnding
            ? t('invest.confirm.idSavedNow', { digits: savedIdEnding })
            : t('invest.confirm.idRegistered', { date: formatDate(view.nationalId.registeredAt) })
        }}
        {{ t('invest.confirm.idOnlyReader', { reader: view.readerLabel }) }}
      </p>
      <p v-if="openMissing.length" class="mb-0 mt-2">{{ t('invest.confirm.doneMissing') }}</p>
    </v-alert>
    <p v-else class="intro mb-4">{{ t('invest.confirm.intro', { name }) }}</p>

    <v-card v-if="!committed || openMissing.length" variant="outlined" class="pa-4">
      <form @submit.prevent="submit(!committed)">
        <!-- Name, as on the ID: prefilled, always confirmed -->
        <template v-if="!committed">
          <p class="field-label">{{ t('invest.confirm.legalName') }}</p>
          <v-text-field
            v-model="form.legalName"
            :aria-label="t('invest.confirm.legalName')"
            :hint="t('invest.confirm.legalNameHint')"
            persistent-hint
            variant="outlined"
            density="comfortable"
            autocomplete="name"
            class="mb-4"
          />

          <!-- Amount: the interest answer, prefilled -->
          <p class="field-label">{{ t('invest.confirm.amount') }}</p>
          <div class="d-flex flex-wrap mb-2" style="gap: 8px;">
            <v-btn
              v-for="a in amountOptions"
              :key="a"
              :variant="!customAmount && form.amountNok === a ? 'flat' : 'outlined'"
              :style="!customAmount && form.amountNok === a ? 'background: #fff; color: #111;' : ''"
              class="text-none"
              @click="pickAmount(a)"
            >
              {{ nok(a) }}
            </v-btn>
            <v-btn
              v-if="amountStep"
              :variant="customAmount ? 'flat' : 'outlined'"
              :style="customAmount ? 'background: #fff; color: #111;' : ''"
              class="text-none"
              @click="customAmount = true"
            >
              {{ t('invest.form.otherAmount') }}
            </v-btn>
          </div>
          <v-text-field
            v-if="customAmount"
            v-model.number="form.amountNok"
            type="number"
            :label="t('invest.form.otherAmountLabel')"
            variant="outlined"
            density="comfortable"
            suffix="NOK"
            class="mb-2"
            style="max-width: 320px;"
          />

          <!-- Vehicle: "unsure" is not an answer at this step -->
          <p class="field-label mt-4">{{ t('invest.confirm.vehicle') }}</p>
          <v-radio-group v-model="form.vehicle" hide-details class="mb-4">
            <v-radio value="holding" :label="t('invest.confirm.vehicleHolding')" />
            <v-radio value="personal" :label="t('invest.confirm.vehiclePersonal')" />
          </v-radio-group>
        </template>

        <!-- Holding -->
        <template v-if="form.vehicle === 'holding' && (!committed || openMissing.includes('holding') || openMissing.includes('holdingAddress'))">
          <p class="field-label">{{ t('invest.confirm.holding') }}</p>
          <v-radio-group v-if="view.holdings.length" v-model="form.holdingChoice" hide-details class="mb-2">
            <v-radio v-for="h in view.holdings" :key="h.id" :value="h.id">
              <template #label>
                <span>
                  <strong>{{ h.name }}</strong>
                  <span class="muted d-block">
                    <template v-if="h.orgNumber">{{ t('invest.confirm.orgNr') }} {{ h.orgNumber }}</template>
                    <template v-if="h.orgNumber && h.address"> · </template>
                    <template v-if="h.address">{{ addressLine(h.address) }}</template>
                  </span>
                </span>
              </template>
            </v-radio>
            <v-radio value="new" :label="t('invest.confirm.holdingOther')" />
          </v-radio-group>

          <div v-if="form.holdingChoice === 'new' || !view.holdings.length" class="sub-block mb-4">
            <div class="d-flex flex-wrap mb-3" style="gap: 8px;">
              <v-btn
                v-for="c in ['NO', 'SE'] as const"
                :key="c"
                size="small"
                :variant="form.holdingCountry === c ? 'flat' : 'outlined'"
                :style="form.holdingCountry === c ? 'background: #fff; color: #111;' : ''"
                class="text-none"
                @click="form.holdingCountry = c; brreg = null"
              >
                {{ c === 'NO' ? t('invest.confirm.holdingNo') : t('invest.confirm.holdingSe') }}
              </v-btn>
            </div>
            <v-text-field
              v-model="form.orgNumber"
              :label="form.holdingCountry === 'NO' ? t('invest.confirm.orgNrNo') : t('invest.confirm.orgNrSe')"
              :error-messages="orgNumberError"
              inputmode="numeric"
              variant="outlined"
              density="comfortable"
              style="max-width: 320px;"
              @blur="lookup"
            />
            <!-- Norway: Brreg's name and address, to see before confirming -->
            <v-alert v-if="form.holdingCountry === 'NO' && brreg" :type="brreg.defunct ? 'warning' : 'info'" variant="outlined" class="text-left mb-2">
              <p class="mb-0 font-weight-bold">{{ brreg.name }}</p>
              <p v-if="brreg.address" class="mb-0">{{ addressLine(brreg.address) }}</p>
              <p class="mb-0 muted">{{ brreg.defunct ? t('invest.confirm.brregDefunct') : t('invest.confirm.brregFound') }}</p>
            </v-alert>
            <!-- Sweden: typed, Bolagsverket has no free lookup -->
            <template v-if="form.holdingCountry === 'SE'">
              <v-text-field v-model="form.abName" :label="t('invest.confirm.abName')" variant="outlined" density="comfortable" />
              <InvestAddressFields v-model="form.abAddress" country="SE" />
            </template>
          </div>

          <!-- A Norwegian holding Brreg had no address for -->
          <div v-if="needsHoldingAddress" class="sub-block mb-4">
            <p class="field-label">{{ t('invest.confirm.holdingAddress') }}</p>
            <InvestAddressFields v-model="form.holdingAddress" :country="selectedHolding?.registryCountry === 'SE' ? 'SE' : 'NO'" />
          </div>

          <!-- A Swedish AB: firmateckning (formation/sweden-signing.md §3) -->
          <div v-if="swedishHolding" class="sub-block mb-4">
            <p class="field-label">{{ t('invest.confirm.signsAlone') }}</p>
            <v-radio-group v-model="form.signsAlone" hide-details inline>
              <v-radio :value="true" :label="t('invest.confirm.yes')" />
              <v-radio :value="false" :label="t('invest.confirm.no')" />
            </v-radio-group>
            <template v-if="form.signsAlone === false">
              <p class="muted mb-2">{{ t('invest.confirm.coSigner') }}</p>
              <v-text-field v-model="form.coSignerName" :label="t('invest.confirm.coSignerName')" variant="outlined" density="comfortable" />
              <v-text-field v-model="form.coSignerEmail" type="email" :label="t('invest.confirm.coSignerEmail')" variant="outlined" density="comfortable" />
            </template>
          </div>
        </template>

        <!-- Personal: home address -->
        <template v-if="form.vehicle === 'personal'">
          <p class="field-label">{{ t('invest.confirm.address') }}</p>
          <p v-if="view.personalAddress && !editAddress" class="known mb-4">
            {{ addressLine(view.personalAddress) }}
            <a href="#" class="inline-link ml-2" @click.prevent="editAddress = true">{{ t('invest.confirm.change') }}</a>
          </p>
          <div v-else class="mb-2">
            <InvestAddressFields v-model="form.address" :country="view.country" />
          </div>
        </template>

        <!-- Phone: only when we have none -->
        <template v-if="!view.phone">
          <p class="field-label">{{ t('invest.confirm.phone') }}</p>
          <v-text-field
            v-model="form.phone"
            :aria-label="t('invest.confirm.phone')"
            type="tel"
            autocomplete="tel"
            :hint="t('invest.confirm.phoneHint')"
            persistent-hint
            variant="outlined"
            density="comfortable"
            class="mb-4"
            style="max-width: 320px;"
          />
        </template>

        <!-- The ID number: only when the rule asks, write-only, encrypted -->
        <template v-if="idRequired && !view.nationalId">
          <p class="field-label">
            {{ idCountry === 'NO' ? t('invest.confirm.idNo') : t('invest.confirm.idSe') }}
          </p>
          <p class="muted mb-2">{{ idWhy }}</p>
          <template v-if="view.nationalIdAvailable">
            <div class="d-flex flex-wrap mb-2" style="gap: 8px;">
              <v-btn
                v-for="c in ['NO', 'SE'] as const"
                :key="c"
                size="small"
                :variant="idCountry === c ? 'flat' : 'outlined'"
                :style="idCountry === c ? 'background: #fff; color: #111;' : ''"
                class="text-none"
                @click="form.idCountry = c"
              >
                {{ c === 'NO' ? t('invest.confirm.idKindNo') : t('invest.confirm.idKindSe') }}
              </v-btn>
            </div>
            <v-text-field
              v-model="form.nationalId"
              :label="idCountry === 'NO' ? t('invest.confirm.idNoLabel') : t('invest.confirm.idSeLabel')"
              :error-messages="idError"
              inputmode="numeric"
              autocomplete="off"
              spellcheck="false"
              variant="outlined"
              density="comfortable"
              prepend-inner-icon="mdi-lock-outline"
              style="max-width: 320px;"
            />
            <!-- Said next to the field, in plain words (Snorre 2026-12-21) -->
            <div class="secure-note mb-4">
              <v-icon size="18" color="#8fd19e">mdi-shield-lock-outline</v-icon>
              <p class="mb-0">{{ t('invest.confirm.idSecure', { reader: view.readerLabel }) }}</p>
            </div>
          </template>
          <v-alert v-else type="info" variant="outlined" class="mb-4 text-left">{{ t('invest.confirm.idLater') }}</v-alert>
        </template>
        <p v-else-if="idRequired && view.nationalId" class="known mb-4">
          <v-icon size="16" color="#8fd19e">mdi-shield-check-outline</v-icon>
          {{ savedIdEnding ? t('invest.confirm.idSavedNow', { digits: savedIdEnding }) : t('invest.confirm.idRegistered', { date: formatDate(view.nationalId.registeredAt) }) }}
        </p>

        <!-- Swedes: how they sign (formation/sweden-signing.md §5) -->
        <template v-if="view.country === 'SE' && (!committed || openMissing.includes('signingMethod'))">
          <p class="field-label">{{ t('invest.confirm.bankIdSe') }}</p>
          <v-radio-group v-model="form.signingMethod" hide-details class="mb-4">
            <v-radio value="bankid_se" :label="t('invest.confirm.bankIdSeYes')" />
            <v-radio value="paper" :label="t('invest.confirm.bankIdSeNo')" />
          </v-radio-group>
        </template>

        <!-- The binding sentence -->
        <v-checkbox v-if="!committed" v-model="form.agree" hide-details class="mb-3">
          <template #label>
            <span class="agree">{{ t('invest.confirm.agree', { name, amount: nok(form.amountNok) }) }}</span>
          </template>
        </v-checkbox>

        <v-btn
          type="submit"
          :loading="saving"
          :disabled="!canSubmit"
          size="large"
          block
          style="background-color: white; color: #111;"
        >
          {{ committed ? t('invest.confirm.saveRest') : t('invest.confirm.submit') }}
        </v-btn>
        <v-alert v-if="error" type="warning" variant="outlined" class="mt-3 text-left">{{ error }}</v-alert>

        <div v-if="!committed && view.open" class="mt-4 text-center">
          <a v-if="!confirmDecline" href="#" class="inline-link" @click.prevent="confirmDecline = true">{{ t('invest.confirm.decline') }}</a>
          <span v-else>
            {{ t('invest.confirm.declineSure') }}
            <a href="#" class="inline-link ml-2" @click.prevent="decline">{{ t('invest.confirm.declineYes') }}</a>
            <a href="#" class="inline-link ml-2" @click.prevent="confirmDecline = false">{{ t('invest.confirm.declineNo') }}</a>
          </span>
        </div>
      </form>
    </v-card>
  </section>
</template>

<script setup lang="ts">
// The binding confirmation of a CTORI yes (ctori-4 formation, Snorre 2026-12-21): prefilled
// with what we hold, asking only what the stiftelse still needs. The server decides what is
// missing and who must give an ID number (server/utils/investConfirmationRules.ts); the
// checksums run here too, only to say early that a number is mistyped.
import { nationalIdReasons, parseNationalId, parseOrgNumber } from '~~/server/utils/investConfirmationRules'

type Country = 'NO' | 'SE'
interface Address {
  street: string
  postalCode: string
  city: string
  country: string
}
interface View {
  visible: boolean
  open: boolean
  preview: boolean
  eligible: boolean
  phase: string | null
  committedAt: string | null
  amountNok: number | null
  vehicle: 'holding' | 'personal' | null
  country: Country
  boardRole: 'chair' | 'member' | 'deputy' | null
  legalName: string
  phone: string | null
  holdings: {
    id: string
    name: string
    orgNumber: string | null
    registryCountry: string | null
    address: Address | null
  }[]
  holdingId: string | null
  personalAddress: Address | null
  nationalId: { registeredAt: string } | null
  nationalIdAvailable: boolean
  readerLabel: string
  signingMethod: string | null
  signsAlone: boolean | null
  missing: string[]
}

const props = defineProps<{
  slug: string
  name: string
  amountOptions: number[]
  amountMin: number | null
  amountStep: number | null
}>()
const emit = defineEmits<{ shown: [boolean] }>()

const { t, te } = useI18n()
const { tag, formatDate } = useLocaleDate()

const view = ref<View | null>(null)
const saving = ref(false)
const error = ref('')
const customAmount = ref(false)
const editAddress = ref(false)
const confirmDecline = ref(false)
const savedIdEnding = ref<string | null>(null)
const brreg = ref<{ name: string; defunct: boolean; address: Address | null } | null>(null)
const emptyAddress = (country: Country): Address => ({ street: '', postalCode: '', city: '', country })
const form = ref({
  legalName: '',
  amountNok: null as number | null,
  vehicle: null as 'holding' | 'personal' | null,
  holdingChoice: null as string | null,
  holdingCountry: 'NO' as Country,
  orgNumber: '',
  abName: '',
  abAddress: emptyAddress('SE'),
  holdingAddress: emptyAddress('NO'),
  address: emptyAddress('NO'),
  phone: '',
  idCountry: null as Country | null,
  nationalId: '',
  signingMethod: null as string | null,
  signsAlone: null as boolean | null,
  coSignerName: '',
  coSignerEmail: '',
  agree: false,
})

const committed = computed(() => view.value?.phase === 'committed')
const openMissing = computed(() => (committed.value ? (view.value?.missing ?? []) : []))
const idCountry = computed<Country>(() => form.value.idCountry ?? view.value?.country ?? 'NO')
const newHolding = computed(
  () => form.value.vehicle === 'holding' && (form.value.holdingChoice === 'new' || !view.value?.holdings.length),
)
const selectedHolding = computed(() => view.value?.holdings.find((h) => h.id === form.value.holdingChoice) ?? null)
const swedishHolding = computed(
  () =>
    form.value.vehicle === 'holding' &&
    (newHolding.value ? form.value.holdingCountry === 'SE' : selectedHolding.value?.registryCountry === 'SE'),
)
const needsHoldingAddress = computed(
  () =>
    form.value.vehicle === 'holding' &&
    ((selectedHolding.value?.orgNumber && !selectedHolding.value.address) ||
      (newHolding.value && form.value.holdingCountry === 'NO' && brreg.value && !brreg.value.address)),
)

// The same rule as the server, on the vehicle being chosen now.
const idReasons = computed(() =>
  view.value
    ? nationalIdReasons({ vehicle: form.value.vehicle, country: view.value.country, boardRole: view.value.boardRole })
    : [],
)
const idRequired = computed(() => idReasons.value.length > 0)
const idWhy = computed(() => t(`invest.confirm.idWhy.${idReasons.value[0] ?? 'personal'}`))

const orgNumberError = computed(() =>
  form.value.orgNumber && !parseOrgNumber(form.value.holdingCountry, form.value.orgNumber)
    ? t(form.value.holdingCountry === 'NO' ? 'invest.confirm.errors.orgNumberNo' : 'invest.confirm.errors.orgNumberSe')
    : '',
)
const idError = computed(() =>
  form.value.nationalId && !parseNationalId(idCountry.value, form.value.nationalId)
    ? t(idCountry.value === 'NO' ? 'invest.confirm.errors.fnr' : 'invest.confirm.errors.personnummer')
    : '',
)

const canSubmit = computed(() => {
  if (!view.value?.open || saving.value) return false
  if (committed.value) return true
  return (
    form.value.agree &&
    Boolean(form.value.amountNok) &&
    Boolean(form.value.vehicle) &&
    !idError.value &&
    !orgNumberError.value
  )
})

const doneText = computed(() => {
  const v = view.value
  if (!v) return ''
  const h = v.holdings.find((x) => x.id === v.holdingId)
  return v.vehicle === 'holding' && h
    ? t('invest.confirm.doneHolding', { amount: nok(v.amountNok), holding: h.name, date: formatDate(v.committedAt) })
    : t('invest.confirm.donePersonal', { amount: nok(v.amountNok), date: formatDate(v.committedAt) })
})

function nok(value: number | null | undefined): string {
  if (!value) return ''
  return new Intl.NumberFormat(tag.value, { style: 'currency', currency: 'NOK', maximumFractionDigits: 0 }).format(
    value,
  )
}
function addressLine(a: Address): string {
  return `${a.street}, ${a.postalCode} ${a.city}${a.country && a.country !== 'NO' ? `, ${a.country}` : ''}`
}
function pickAmount(a: number) {
  customAmount.value = false
  form.value.amountNok = a
}

function prefill(v: View) {
  form.value.legalName = v.legalName
  form.value.amountNok = v.amountNok
  customAmount.value = v.amountNok !== null && !props.amountOptions.includes(v.amountNok)
  form.value.vehicle = v.vehicle ?? (v.holdings.length ? 'holding' : null)
  form.value.holdingChoice = v.holdingId ?? (v.holdings.length ? null : 'new')
  form.value.holdingCountry = v.country
  form.value.address = emptyAddress(v.country)
  form.value.signingMethod = v.signingMethod
  form.value.signsAlone = v.signsAlone
}

async function load() {
  try {
    view.value = await $fetch<View>(`/api/member/invest/${props.slug}/confirmation`)
    prefill(view.value)
  } catch {
    view.value = null
  }
  // Only an OPEN step stands in for the interest form; the committee's preview sits above it.
  emit('shown', Boolean(view.value?.visible && view.value.eligible && view.value.open))
}

async function lookup() {
  brreg.value = null
  if (form.value.holdingCountry !== 'NO') return
  const nr = parseOrgNumber('NO', form.value.orgNumber)
  if (!nr) return
  try {
    brreg.value = await $fetch(`/api/member/invest/${props.slug}/confirmation/brreg/${nr}`)
  } catch (err: any) {
    const key = err?.data?.message
    error.value = key && te(key) ? t(key) : t('invest.confirm.errors.brregUnknown')
  }
}

const filled = (a: Address) => (a.street || a.postalCode || a.city ? a : undefined)

function body(confirm: boolean) {
  const f = form.value
  const b: Record<string, unknown> = { confirm }
  if (!committed.value) {
    b.legalName = f.legalName
    b.amountNok = f.amountNok
    b.vehicle = f.vehicle
  }
  if (f.vehicle === 'holding') {
    if (newHolding.value && f.orgNumber) {
      b.holding = {
        country: f.holdingCountry,
        orgNumber: f.orgNumber,
        ...(f.holdingCountry === 'SE' ? { name: f.abName, address: filled(f.abAddress) } : {}),
      }
    } else if (f.holdingChoice && f.holdingChoice !== 'new') b.holding = { id: f.holdingChoice }
    if (needsHoldingAddress.value) b.holdingAddress = filled(f.holdingAddress)
    if (swedishHolding.value) {
      b.signsAlone = f.signsAlone
      if (f.signsAlone === false) b.coSigner = { name: f.coSignerName, email: f.coSignerEmail }
    }
  }
  if (f.vehicle === 'personal' && (editAddress.value || !view.value?.personalAddress)) b.address = filled(f.address)
  if (f.phone) b.phone = f.phone
  if (idRequired.value && f.nationalId) b.nationalId = { country: idCountry.value, value: f.nationalId }
  if (view.value?.country === 'SE') b.signingMethod = f.signingMethod
  return b
}

function explain(err: any): string {
  const key = err?.data?.message
  if (key === 'invest.confirm.errors.missing') {
    const missing: string[] = err?.data?.data?.missing ?? []
    return t('invest.confirm.errors.missing', {
      fields: missing.map((m) => t(`invest.confirm.fields.${m}`)).join(', '),
    })
  }
  return key && te(key) ? t(key) : t('invest.errors.unknown')
}

async function submit(confirm: boolean) {
  saving.value = true
  error.value = ''
  try {
    const r = await $fetch<{ view: View; savedIdEnding: string | null }>(
      `/api/member/invest/${props.slug}/confirmation`,
      {
        method: 'POST',
        body: body(confirm),
      },
    )
    view.value = r.view
    if (r.savedIdEnding) savedIdEnding.value = r.savedIdEnding
    form.value.nationalId = ''
    editAddress.value = false
    if (r.view.phase === 'committed') {
      await nextTick()
      document.getElementById('invest-confirmed')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  } catch (err: any) {
    error.value = explain(err)
  } finally {
    saving.value = false
  }
}

async function decline() {
  saving.value = true
  error.value = ''
  try {
    await $fetch(`/api/member/invest/${props.slug}/confirmation`, { method: 'POST', body: { decline: true } })
    // The page shows the declined answer from here on.
    window.location.reload()
  } catch (err: any) {
    error.value = explain(err)
  } finally {
    saving.value = false
  }
}

onMounted(load)
</script>

<style scoped>
.section-title {
  font-size: 1.2rem;
  font-weight: 700;
  color: #fff;
  margin-bottom: 0.75rem;
}
.intro {
  color: #ccc;
  font-size: 14px;
  line-height: 1.6;
  max-width: 640px;
}
.field-label {
  color: #fff;
  font-weight: 600;
  font-size: 14px;
  margin-bottom: 8px;
}
.muted {
  color: #aaa;
  font-size: 13px;
}
.known {
  color: #ddd;
  font-size: 14px;
}
.sub-block {
  border-left: 2px solid rgba(255, 255, 255, 0.2);
  padding-left: 14px;
}
.secure-note {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  max-width: 520px;
  padding: 10px 12px;
  border: 1px solid rgba(143, 209, 158, 0.45);
  border-radius: 4px;
  background: rgba(143, 209, 158, 0.06);
  color: #dfe;
  font-size: 13px;
  line-height: 1.5;
}
.agree {
  color: #fff;
  font-size: 14px;
  line-height: 1.5;
}
.inline-link {
  color: #aaa;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.inline-link:hover {
  color: #fff;
}
</style>
