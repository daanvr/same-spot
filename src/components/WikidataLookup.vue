<script setup lang="ts">
/**
 * Type ordinary text, pick a Wikidata item. Suggestions come from Wikidata's
 * own searches, in the interface language: items whose name begins with the
 * text, and – when those are few – items that have the words ("eiffel tower
 * paris"). A pasted Q-id works too.
 */
import { onBeforeUnmount, ref, watch } from 'vue';
import { CdxLookup, type MenuItemData } from '@wikimedia/codex';
import { suggestItems, type ItemSuggestion } from '@/api/wikidata';
import { locale, t } from '@/i18n';

const props = withDefaults(defineProps<{
  placeholder?: string;
  ariaLabel?: string;
  /** Empty the field after a choice (for "add another" style use). */
  clearOnSelect?: boolean;
  /** Text to start with. */
  initial?: string;
}>(), { clearOnSelect: false, initial: '' });

const emit = defineEmits<{ (e: 'select', item: ItemSuggestion): void }>();

const selected = ref<string | null>(null);
const input = ref(props.initial);
const items = ref<MenuItemData[]>([]);
const failed = ref(false);
const results = new Map<string, ItemSuggestion>();
let timer: number | undefined;
let controller: AbortController | null = null;

function onInput(value: string | number) {
  const text = String(value);
  clearTimeout(timer);
  controller?.abort();
  failed.value = false;
  if (!text.trim()) {
    items.value = [];
    return;
  }
  // Still showing the chosen item's label: nothing to search for.
  if (selected.value && results.get(selected.value)?.label === text) return;
  timer = window.setTimeout(async () => {
    const { signal } = (controller = new AbortController());
    try {
      // The field shows "busy" until the first list is here; a later list extends it.
      for await (const list of suggestItems(text, locale.value, { signal })) {
        if (signal.aborted) return; // the text has changed meanwhile
        results.clear();
        for (const item of list) results.set(item.id, item);
        items.value = list.map((item) => ({
          value: item.id,
          label: item.label,
          supportingText: item.match ? `${item.match} · ${item.id}` : item.id,
          description: item.description,
        }));
      }
    } catch (err) {
      if (signal.aborted || (err as Error).name === 'AbortError') return;
      failed.value = true;
      items.value = [];
    }
  }, 160);
}

watch(selected, (id) => {
  const item = id ? results.get(id) : undefined;
  if (!item) return;
  emit('select', item);
  if (props.clearOnSelect) {
    selected.value = null;
    input.value = '';
    items.value = [];
  }
});

onBeforeUnmount(() => {
  clearTimeout(timer);
  controller?.abort();
});

if (props.initial) onInput(props.initial);
</script>

<template>
  <cdx-lookup
    v-model:selected="selected"
    v-model:input-value="input"
    class="wd-lookup"
    :menu-items="items"
    :menu-config="{ visibleItemLimit: 7 }"
    :placeholder="placeholder ?? t('wikidata-lookup-placeholder')"
    :aria-label="ariaLabel ?? t('wikidata-lookup-placeholder')"
    @update:input-value="onInput"
  >
    <template #no-results>
      {{ failed ? t('lookup-failed') : t('lookup-no-results') }}
    </template>
  </cdx-lookup>
</template>

<style scoped>
.wd-lookup { width: 100%; }
</style>
