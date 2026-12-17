<template>
  <!-- A PDF opens the commentable view (pages, pins: dokument/<key>); the raw file stays one
       tap away on the right. Anything else opens the file, as before. -->
  <div v-if="viewable" class="doc-row doc-row-split">
    <NuxtLink :to="viewTo" class="doc-main" @click="$emit('open', 'view')">
      <v-icon size="18" class="mr-3 doc-icon" aria-hidden="true">{{ icon }}</v-icon>
      <span class="doc-text">
        <span class="doc-title">{{ doc.title }}</span>
        <span class="doc-meta">{{ meta }} · {{ t('deals.case.docCommentable') }}</span>
      </span>
      <v-icon size="18" class="doc-open" aria-hidden="true">mdi-comment-text-outline</v-icon>
    </NuxtLink>
    <a
      :href="href"
      target="_blank"
      rel="noopener"
      class="doc-raw"
      :title="t('deals.case.docRaw')"
      :aria-label="`${t('deals.case.docRaw')}: ${doc.title}`"
      @click="$emit('open', 'raw')"
    >
      <v-icon size="18" aria-hidden="true">mdi-download</v-icon>
    </a>
  </div>
  <a v-else :href="href" target="_blank" rel="noopener" class="doc-row" @click="$emit('open', 'raw')">
    <v-icon size="18" class="mr-3 doc-icon" aria-hidden="true">{{ icon }}</v-icon>
    <span class="doc-text">
      <span class="doc-title">{{ doc.title }}</span>
      <span class="doc-meta">{{ meta }}</span>
    </span>
    <v-icon size="16" class="doc-open" aria-hidden="true">mdi-open-in-new</v-icon>
  </a>
</template>

<script setup lang="ts">
// One row of a case's "Materialet": the document's title, version, date and size.
const props = defineProps<{
  slug: string
  doc: { id: string; key: string; title: string; contentType: string }
  /** the raw file (GET /api/member/deals/:slug/documents/:id) */
  href: string
  meta: string
  icon: string
}>()
defineEmits<{ open: [how: 'view' | 'raw'] }>()

const { t } = useI18n()
const viewable = computed(() => props.doc.contentType === 'application/pdf')
const viewTo = computed(() => `/member/caser/${props.slug}/dokument/${props.doc.key}`)
</script>

<style scoped>
.doc-row {
  display: flex;
  align-items: center;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  padding: 12px 14px;
  margin-bottom: 8px;
  color: #fff;
  text-decoration: none;
}
.doc-row:hover,
.doc-row:focus-visible,
.doc-main:hover,
.doc-main:focus-visible,
.doc-raw:hover,
.doc-raw:focus-visible {
  background: rgba(255, 255, 255, 0.07);
}
.doc-row-split {
  padding: 0;
  align-items: stretch;
}
.doc-main {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  padding: 12px 14px;
  color: #fff;
  text-decoration: none;
  border-radius: 8px 0 0 8px;
}
.doc-raw {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 48px;
  color: #aaa;
  border-left: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 0 8px 8px 0;
}
.doc-icon,
.doc-open {
  color: #aaa;
  flex: none;
}
.doc-text {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
.doc-title {
  font-size: 14.5px;
  font-weight: 500;
}
.doc-meta {
  color: #999;
  font-size: 12.5px;
}
</style>
