/**
 * A tiny hash router. Hash-based so the site works from any static host and
 * any path without server rewrites.
 *
 *   #/              choose what to look for
 *   #/item/Q243     the photos that may show that item
 *
 * Anything else (the addresses of earlier versions of the tool among them)
 * shows the start.
 */
import { reactive } from 'vue';

export type RouteName = 'start' | 'item';

export const route = reactive({
  name: 'start' as RouteName,
  /** For "item": its Wikidata id. */
  item: '',
});

const ITEM_ID = /^Q[1-9]\d*$/;

function parse(hash: string) {
  const parts = hash.replace(/^#\/?/, '').split(/[/?]/);
  const id = (parts[1] || '').toUpperCase();
  if (parts[0] === 'item' && ITEM_ID.test(id)) {
    route.name = 'item';
    route.item = id;
    return;
  }
  route.name = 'start';
  route.item = '';
}

export function go(path: string, replace = false) {
  const hash = `#/${path.replace(/^\/+/, '')}`;
  if (location.hash === hash) { parse(hash); return; }
  if (replace) history.replaceState(null, '', hash);
  else history.pushState(null, '', hash);
  parse(hash);
}

export const itemPath = (id: string) => `item/${id}`;

export function initRouter() {
  parse(location.hash);
  window.addEventListener('hashchange', () => parse(location.hash));
  window.addEventListener('popstate', () => parse(location.hash));
}
