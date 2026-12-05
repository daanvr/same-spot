<script setup lang="ts">
/** Every app-level dialog, mounted once. They open through `ui.dialog`. */
import ExportDialog from './dialogs/ExportDialog.vue';
import PublishDialog from './dialogs/PublishDialog.vue';
import InfoDialogs from './dialogs/InfoDialogs.vue';
</script>

<template>
  <ExportDialog />
  <PublishDialog />
  <InfoDialogs />
</template>
