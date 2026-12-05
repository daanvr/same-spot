/**
 * A tiny hash router. Hash-based so the site works from any static host and
 * any path without server rewrites.
 *
 *   #/                      overview of sets
 *   #/set/<id>/collect      find and pick files
 *   #/set/<id>/mark         mark spots
 *   #/open/<page title>     open a set saved on Commons
 *   #/example               open the bundled example
 */
import { reactive } from 'vue';

export type RouteName = 'home' | 'collect' | 'mark' | 'open' | 'example';

export const route = reactive({
  name: 'home' as RouteName,
  setId: '',
  /** For "open": the wiki page title. */
  page: '',
});

function parse(hash: string) {
  const path = hash.replace(/^#\/?/, '');
  const parts = path.split('/');
  if (parts[0] === 'set' && parts[1]) {
    route.name = parts[2] === 'collect' ? 'collect' : 'mark';
    route.setId = parts[1];
    route.page = '';
    return;
  }
  if (parts[0] === 'open' && parts.length > 1) {
    let page = parts.slice(1).join('/');
    try { page = decodeURIComponent(page); } catch { /* keep as typed */ }
    route.name = 'open';
    route.page = page.replace(/_/g, ' ');
    route.setId = '';
    return;
  }
  if (parts[0] === 'example') {
    route.name = 'example';
    route.setId = '';
    route.page = '';
    return;
  }
  route.name = 'home';
  route.setId = '';
  route.page = '';
}

export function go(path: string, replace = false) {
  const hash = `#/${path.replace(/^\/+/, '')}`;
  if (location.hash === hash) { parse(hash); return; }
  if (replace) history.replaceState(null, '', hash);
  else history.pushState(null, '', hash);
  parse(hash);
}

export const setPath = (id: string, view: 'collect' | 'mark') => `set/${id}/${view}`;

export function initRouter() {
  parse(location.hash);
  window.addEventListener('hashchange', () => parse(location.hash));
  window.addEventListener('popstate', () => parse(location.hash));
}
