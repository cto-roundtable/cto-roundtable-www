<template>
  <div class="faq-answer">
    <template v-for="(b, i) in blocks" :key="i">
      <p v-if="b.type === 'p'">
        <template v-for="(s, j) in b.spans" :key="j"><strong v-if="s.bold">{{ s.text }}</strong><template v-else>{{ s.text }}</template></template>
      </p>
      <ul v-else>
        <li v-for="(item, k) in b.items" :key="k">
          <template v-for="(s, j) in item" :key="j"><strong v-if="s.bold">{{ s.text }}</strong><template v-else>{{ s.text }}</template></template>
        </li>
      </ul>
    </template>
  </div>
</template>

<script setup lang="ts">
// An FAQ answer: plain text as paragraphs, lists and bold (app/utils/investQuestions.ts
// faqBlocks), rendered as text by Vue, never through v-html.
const props = defineProps<{ text: string }>()
const blocks = computed(() => faqBlocks(props.text))
</script>

<style scoped>
.faq-answer {
  color: #ddd;
  font-size: 15px;
  line-height: 1.6;
}
.faq-answer p {
  margin: 0 0 10px;
}
.faq-answer ul {
  margin: 0 0 10px 20px;
}
.faq-answer li {
  margin-bottom: 4px;
}
.faq-answer strong {
  color: #fff;
}
</style>
