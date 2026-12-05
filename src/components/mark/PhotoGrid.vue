<script setup lang="ts">
/**
 * All photos of the set side by side. In "fit" mode the grid is laid out so
 * every photo is visible at once without scrolling, which is what makes the
 * linked highlighting readable: hover a spot and see it in all photos.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import PhotoTile from './PhotoTile.vue';
import type { FileRef } from '@/lib/model';
import { prefs } from '@/stores/ui';

const props = defineProps<{ files: FileRef[]; readonly?: boolean }>();
defineEmits<{ (e: 'remove-request', file: FileRef): void }>();

const el = ref<HTMLElement | null>(null);
const area = reactive({ w: 0, h: 0 });
const GAP = 8;
const HEAD = 30;
/** Below this a tile is too small to point at anything: the grid scrolls instead. */
const MIN_TILE_H = 124;

const layout = computed(() => {
  const n = props.files.length;
  if (!n || !area.w || !area.h) return { cols: 1, rowH: 300, scroll: false };
  if (prefs.tileSize !== 'fit') {
    const min = prefs.tileSize === 's' ? 220 : prefs.tileSize === 'm' ? 340 : 520;
    const cols = Math.max(1, Math.min(n, Math.floor((area.w + GAP) / (min + GAP))));
    const tileW = (area.w - GAP * (cols - 1)) / cols;
    return { cols, rowH: Math.round(tileW * 0.78) + HEAD, scroll: true };
  }
  // Fit everything: pick the column count that gives the largest photos.
  let best = { cols: 1, rowH: MIN_TILE_H, score: -1 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const tileW = (area.w - GAP * (cols - 1)) / cols;
    const tileH = (area.h - GAP * (rows - 1)) / rows;
    const photoH = tileH - HEAD;
    // Score: the size of a 4:3 photo that fits the tile.
    const score = Math.min(tileW, photoH * (4 / 3));
    if (score > best.score) best = { cols, rowH: tileH, score };
  }
  if (best.rowH < MIN_TILE_H) {
    // Too many photos to fit comfortably: keep a usable size and scroll.
    const cols = Math.max(1, Math.floor((area.w + GAP) / (200 + GAP)));
    return { cols, rowH: 180, scroll: true };
  }
  return { cols: best.cols, rowH: Math.floor(best.rowH), scroll: false };
});

let observer: ResizeObserver | null = null;
onMounted(() => {
  observer = new ResizeObserver(() => {
    if (!el.value) return;
    area.w = el.value.clientWidth;
    area.h = el.value.clientHeight;
  });
  observer.observe(el.value!);
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <div ref="el" class="grid" :class="{ 'grid--scroll': layout.scroll }">
    <div
      class="grid__inner"
      :style="{ gridTemplateColumns: `repeat(${layout.cols}, minmax(0, 1fr))`, gridAutoRows: `${layout.rowH}px`, gap: `${GAP}px` }"
    >
      <PhotoTile
        v-for="(file, i) in files"
        :key="file.mid"
        :file="file"
        :index="i"
        :readonly="readonly"
        @remove-request="$emit('remove-request', $event)"
      />
    </div>
  </div>
</template>

<style scoped>
.grid {
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.grid--scroll { overflow-y: auto; }
.grid__inner { display: grid; }
</style>
