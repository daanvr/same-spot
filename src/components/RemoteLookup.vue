<script setup lang="ts">
/**
 * A lookup field whose suggestions come from a remote source (categories,
 * users…): debounced, with stale requests cancelled.
 */
import { onBeforeUnmount, ref, watch } from 'vue';
import { CdxLookup, type MenuItemData } from '@wikimedia/codex';
import { t } from '@/i18n';

const props = withDefaults(defineProps<{
  search: (text: string, signal: AbortSignal) => Promise<MenuItemData[]>;
  placeholder: string;
  /** Empty the field after a choice. */
  clearOnSelect?: boolean;
}>(), { clearOnSelect: false });

const emit = defineEmits<{ (e: 'select', value: string, label: string): void }>();

const selected = ref<string | null>(null);
const input = ref('');
const items = ref<MenuItemData[]>([]);
const failed = ref(false);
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
  // Still showing the chosen entry: nothing to search for.
  const current = items.value.find((i) => i.value === selected.value);
  if (current && (current.label ?? current.value) === text) return;
  timer = window.setTimeout(async () => {
    controller = new AbortController();
    try {
      items.value = await props.search(text, controller.signal);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      failed.value = true;
      items.value = [];
    }
  }, 160);
}

watch(selected, (value) => {
  if (value === null) return;
  const item = items.value.find((i) => i.value === value);
  emit('select', String(value), String(item?.label ?? value));
  if (props.clearOnSelect) {
    selected.value = null;
    input.value = '';
    items.value = [];
  }
});

/** Show a value that was chosen elsewhere (for example by following a link). */
function setText(text: string) {
  clearTimeout(timer);
  controller?.abort();
  selected.value = null;
  items.value = [];
  input.value = text;
}
defineExpose({ setText });

onBeforeUnmount(() => {
  clearTimeout(timer);
  controller?.abort();
});
</script>

<template>
  <cdx-lookup
    v-model:selected="selected"
    v-model:input-value="input"
    class="remote-lookup"
    :menu-items="items"
    :menu-config="{ visibleItemLimit: 7 }"
    :placeholder="placeholder"
    :aria-label="placeholder"
    @update:input-value="onInput"
  >
    <template #no-results>
      {{ failed ? t('lookup-failed') : t('lookup-no-results') }}
    </template>
  </cdx-lookup>
</template>

<style scoped>
.remote-lookup { width: 100%; }
</style>
