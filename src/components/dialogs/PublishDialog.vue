<script setup lang="ts">
/**
 * Saving the areas to Commons: first what is about to happen and under whose
 * name, then the edits one by one with a way to stop, then how it went.
 * Nothing is saved before the button here is pressed.
 */
import { computed } from 'vue';
import { CdxButton, CdxDialog, CdxIcon, CdxMessage, CdxProgressBar } from '@wikimedia/codex';
import { cdxIconAlert, cdxIconCheck } from '@wikimedia/codex-icons';
import { auth, login, signedIn, signInConfigured } from '@/api/auth';
import { fileName, filePageUrl } from '@/api/commons';
import { isWhole, toPct } from '@/lib/region';
import { reportSignIn } from '@/signin';
import { clearReport, pending, publish, saveToCommons, stopSaving, type PublishResult } from '@/stores/publish';
import { ui } from '@/stores/ui';
import { work } from '@/stores/work';
import { useToast } from '@/toast';
import { fmtNumber, t } from '@/i18n';

const toast = useToast();

const open = computed({
  get: () => ui.dialog === 'publish',
  set: (v: boolean) => {
    if (v || ui.dialog !== 'publish') return;
    ui.dialog = null;
    clearReport(); // a run that is still going keeps its report: the dialog can be opened again
  },
});

const list = computed(() => (open.value ? pending() : []));
/** A run has been made (or is being made) for this item: show how it goes instead of what is to do. */
const reporting = computed(() => publish.item === work.id && (publish.busy || publish.results.length > 0 || !!publish.error));
const succeeded = computed(() => publish.results.filter((r) => r.ok).length);
const failed = computed(() => publish.results.filter((r) => !r.ok));
/** Not tried: the run was stopped, or it broke off. */
const untried = computed(() => Math.max(0, publish.total - publish.results.length));

/** Why an edit was refused, in the user's language where the tool knows the reason. */
function reason(r: PublishResult): string {
  switch (r.code) {
    case 'network':
      return t('error-network');
    case 'signedout':
    case 'assertuserfailed':
    case 'notloggedin':
    case 'mwoauth-invalid-authorization':
      return t('publish-error-signedout');
    case 'missing':
      return t('publish-error-missing');
    case 'permissiondenied':
    case 'protectedpage':
      return t('publish-error-denied');
    case 'blocked':
    case 'autoblocked':
      return t('publish-error-blocked');
    case 'readonly':
      return t('publish-error-readonly');
    default:
      return r.error || t('publish-error-unknown');
  }
}

async function signIn() {
  reportSignIn(toast, await login());
}

function toExport() {
  ui.dialog = 'export';
}

function again() {
  clearReport();
  void saveToCommons();
}
</script>

<template>
  <cdx-dialog
    v-model:open="open"
    class="publish-dialog"
    :title="t('publish-title')"
    :subtitle="work.label ? `${work.label} (${work.id})` : work.id"
    :use-close-button="true"
    :close-button-label="t('close')"
  >
    <!-- How a run goes, or went. -->
    <template v-if="reporting">
      <div class="pub__progress" role="status">
        <cdx-progress-bar v-if="publish.busy" :aria-label="t('publish-busy', fmtNumber(publish.done), fmtNumber(publish.total))" inline />
        <p v-if="publish.busy">{{ t('publish-busy', fmtNumber(publish.done), fmtNumber(publish.total)) }}</p>
        <cdx-message v-else-if="!failed.length && !untried && !publish.error" type="success" inline>
          {{ t('publish-done', succeeded) }}
        </cdx-message>
        <cdx-message v-else type="warning" inline>
          {{ t('publish-partly', fmtNumber(succeeded), fmtNumber(failed.length + untried)) }}
          <template v-if="publish.stopped"> {{ t('publish-stopped') }}</template>
          <template v-else-if="publish.error"> {{ publish.error === 'network' ? t('error-network') : publish.error }}</template>
        </cdx-message>
      </div>

      <ul v-if="publish.results.length" class="pub__list" :aria-label="t('publish-results')">
        <li v-for="r in publish.results" :key="r.mid" :class="{ 'pub__row--failed': !r.ok }">
          <cdx-icon :icon="r.ok ? cdxIconCheck : cdxIconAlert" size="small" />
          <a :href="filePageUrl(r.title)" target="_blank" rel="noopener">{{ fileName(r.title) }}</a>
          <span class="pub__what">{{ r.ok ? (r.did === 'none' ? t('publish-was-there') : t('publish-saved')) : reason(r) }}</span>
        </li>
      </ul>
    </template>

    <!-- Logging in is not set up on this site. -->
    <template v-else-if="!signInConfigured">
      <p>{{ t('publish-unconfigured') }}</p>
      <p>{{ t('publish-unconfigured-meanwhile') }}</p>
    </template>

    <!-- What is about to happen. -->
    <template v-else>
      <cdx-message v-if="!list.length" type="notice" inline>{{ t('publish-nothing') }}</cdx-message>
      <template v-else>
        <p class="pub__lead">{{ t('publish-lead', list.length, work.label || work.id) }}</p>
        <p class="pub__how">{{ t('publish-how') }}</p>
        <cdx-message v-if="signedIn" :type="auth.devToken ? 'warning' : 'notice'" inline>
          {{ auth.devToken ? t('publish-as-dev', auth.username ?? '') : t('publish-as', auth.username ?? '') }}
        </cdx-message>
        <cdx-message v-else type="notice" inline>{{ t('publish-login-first') }}</cdx-message>

        <ul class="pub__list" :aria-label="t('publish-list')">
          <li v-for="f in list" :key="f.mid">
            <a :href="filePageUrl(f.title)" target="_blank" rel="noopener">{{ fileName(f.title) }}</a>
            <span class="pub__what">
              {{ isWhole(f.region) ? t('publish-whole') : toPct(f.region) }}
              <span v-if="f.replaces" class="pub__replaces">{{ t('publish-replaces', f.replaces) }}</span>
            </span>
          </li>
        </ul>
      </template>
    </template>

    <template #footer>
      <div class="pub__actions">
        <template v-if="reporting">
          <cdx-button v-if="publish.busy" action="destructive" @click="stopSaving">{{ t('publish-stop') }}</cdx-button>
          <template v-else>
            <cdx-button v-if="list.length && signedIn" action="progressive" @click="again">{{ t('publish-again', fmtNumber(list.length)) }}</cdx-button>
            <cdx-button :weight="list.length ? 'normal' : 'primary'" :action="list.length ? 'default' : 'progressive'" @click="open = false">{{ t('close') }}</cdx-button>
          </template>
        </template>
        <template v-else-if="!signInConfigured">
          <cdx-button @click="open = false">{{ t('close') }}</cdx-button>
          <cdx-button weight="primary" action="progressive" @click="toExport">{{ t('publish-to-export') }}</cdx-button>
        </template>
        <template v-else>
          <cdx-button @click="open = false">{{ t('cancel') }}</cdx-button>
          <cdx-button v-if="!signedIn" weight="primary" action="progressive" :disabled="auth.busy || !auth.ready" @click="signIn">{{ t('account-login') }}</cdx-button>
          <cdx-button v-else class="pub__go" weight="primary" action="progressive" :disabled="!list.length" @click="saveToCommons">
            {{ t('publish-go', fmtNumber(list.length)) }}
          </cdx-button>
        </template>
      </div>
    </template>
  </cdx-dialog>
</template>

<style scoped>
.pub__lead { margin: 0 0 6px; font-weight: 700; }
.pub__how { margin: 0 0 12px; color: var(--color-subtle); }
.pub__progress { margin-bottom: 12px; }
.pub__progress p { margin: 8px 0 0; }
.pub__list {
  margin: 12px 0 0;
  padding: 0;
  list-style: none;
  max-height: min(40vh, 320px);
  overflow-y: auto;
  border: 1px solid var(--border-color-subtle);
  border-radius: 2px;
}
.pub__list li {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 5px 10px;
  font-size: 0.875rem;
  border-bottom: 1px solid var(--border-color-subtle);
}
.pub__list li:last-child { border-bottom: 0; }
.pub__list li :deep(.cdx-icon) { flex: none; align-self: center; color: var(--color-success); }
.pub__list a { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pub__what { flex: none; max-width: 55%; color: var(--color-subtle); font-size: 0.8125rem; text-align: end; }
.pub__replaces { display: block; }
.pub__row--failed :deep(.cdx-icon), .pub__row--failed .pub__what { color: var(--color-error); }
.pub__row--failed .pub__what { white-space: normal; }
.pub__actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
</style>

<style>
.cdx-dialog.publish-dialog { max-width: min(92vw, 640px); }
</style>
