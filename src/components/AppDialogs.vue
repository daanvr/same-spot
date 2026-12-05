<script setup lang="ts">
/** Every app-level dialog, mounted once. They open through `ui.dialog` and `sync.conflict`. */
import ExportDialog from './dialogs/ExportDialog.vue';
import OpenRemoteDialog from './dialogs/OpenRemoteDialog.vue';
import ConflictDialog from './dialogs/ConflictDialog.vue';
import InfoDialogs from './dialogs/InfoDialogs.vue';
import SetDetailsDialog from './dialogs/SetDetailsDialog.vue';
</script>

<template>
  <ExportDialog />
  <OpenRemoteDialog />
  <ConflictDialog />
  <InfoDialogs />
  <SetDetailsDialog />
</template>
