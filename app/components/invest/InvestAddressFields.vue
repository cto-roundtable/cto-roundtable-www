<template>
  <div class="address-fields">
    <v-text-field
      :model-value="modelValue.street"
      :label="t('invest.confirm.street')"
      autocomplete="street-address"
      variant="outlined"
      density="comfortable"
      @update:model-value="set('street', $event)"
    />
    <div class="d-flex" style="gap: 8px;">
      <v-text-field
        :model-value="modelValue.postalCode"
        :label="t('invest.confirm.postalCode')"
        autocomplete="postal-code"
        inputmode="numeric"
        variant="outlined"
        density="comfortable"
        style="max-width: 140px;"
        @update:model-value="set('postalCode', $event)"
      />
      <v-text-field
        :model-value="modelValue.city"
        :label="t('invest.confirm.city')"
        autocomplete="address-level2"
        variant="outlined"
        density="comfortable"
        @update:model-value="set('city', $event)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
// A postal address for the confirmation step. The country is the caller's (Norway or
// Sweden), checked again on the server (parseAddress: 4 or 5 digit postal code).
interface Address {
  street: string
  postalCode: string
  city: string
  country: string
}
const props = defineProps<{ modelValue: Address; country: 'NO' | 'SE' }>()
const emit = defineEmits<{ 'update:modelValue': [Address] }>()
const { t } = useI18n()

function set(key: keyof Address, value: string) {
  emit('update:modelValue', { ...props.modelValue, [key]: value, country: props.country })
}
</script>
