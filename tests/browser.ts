/**
 * A browser, as far as signing in needs one: a window showing the tool, the
 * window that sign-in opens, and the callback page. For the sign-in tests.
 */
import { readFileSync } from 'node:fs';
import { expect, vi } from 'vitest';
import { FakeStorage } from './helpers';

export interface Popup {
  name: string;
  closed: boolean;
  focused: number;
  location: { href: string };
  /** The window's own copy of sessionStorage, taken the moment it opened. */
  sessionStorage: FakeStorage;
  close(): void;
  focus(): void;
}

/** One browser window showing the tool at an address. */
export function openPage(href: string, name = '') {
  let url = new URL(href);
  const listeners = new Map<string, Array<(ev: unknown) => unknown>>();
  const page = {
    popups: [] as Popup[],
    popupsBlocked: false,
    wentTo: [] as string[],
    addressBar: [] as string[],
    closed: false,
    /** Deliver an event the way the browser does; resolves once the handlers are done. */
    async receive(type: string, ev: unknown) {
      await Promise.all((listeners.get(type) ?? []).map((fn) => fn(ev)));
    },
    location: {
      get href() { return url.href; },
      get origin() { return url.origin; },
      get hostname() { return url.hostname; },
      get pathname() { return url.pathname; },
      get search() { return url.search; },
      get hash() { return url.hash; },
      assign(to: string) { page.wentTo.push(to); },
    },
    history: {
      /** Changes the address without loading anything, and without telling anyone. */
      replaceState(_state: unknown, _title: string, to: string) {
        page.addressBar.push(to);
        url = new URL(to, url);
      },
    },
    window: {
      name,
      addEventListener(type: string, fn: (ev: unknown) => unknown) {
        listeners.set(type, [...(listeners.get(type) ?? []), fn]);
      },
      dispatchEvent(ev: Event) {
        for (const fn of listeners.get(ev.type) ?? []) fn(ev);
        return true;
      },
      open(_url: string, popupName: string) {
        if (page.popupsBlocked) return null;
        const popup: Popup = {
          name: popupName,
          closed: false,
          focused: 0,
          location: { href: '' },
          sessionStorage: (globalThis.sessionStorage as unknown as FakeStorage).copy(),
          close() { this.closed = true; },
          focus() { this.focused++; },
        };
        page.popups.push(popup);
        return popup;
      },
      close() { page.closed = true; },
      setInterval: (fn: () => void, ms: number) => setInterval(fn, ms),
    },
  };
  return page;
}
export type Page = ReturnType<typeof openPage>;

/**
 * Load the tool in a window: fresh instances of the router and the sign-in module, started the
 * way src/main.ts starts them (`routerFirst: false` for the other order).
 * `localStorage` and `fetch` are the caller's to provide (vi.stubGlobal).
 */
export async function loadSignIn(page: Page, session: FakeStorage, { routerFirst = true } = {}) {
  vi.resetModules();
  // No page while the modules load (Vue would take the stand-ins for a real DOM).
  vi.stubGlobal('window', undefined);
  vi.stubGlobal('document', undefined);
  const mod = await import('../src/api/auth');
  const { initRouter, route } = await import('../src/router');
  vi.stubGlobal('window', page.window);
  vi.stubGlobal('location', page.location);
  vi.stubGlobal('history', page.history);
  vi.stubGlobal('sessionStorage', session);
  if (routerFirst) initRouter();
  const ready = mod.initAuth();
  if (!routerFirst) initRouter();
  /** Which page of the tool shows once the modules have started, before anything was awaited. */
  const startedAt = { ...route };
  await ready;
  return { auth: mod.auth, login: mod.login, logout: mod.logout, getToken: mod.getToken, signInConfigured: mod.signInConfigured, canAddLinks: mod.canAddLinks, route, startedAt, page, session };
}
export type Tab = Awaited<ReturnType<typeof loadSignIn>>;

/**
 * Wait for work that does not run on timers (hashing, promises, requests). How long that takes
 * depends on the machine, so the limit is one of time, not of turns of the event loop; it is read
 * from a clock and waited for in a way that no test replaces with a fake. The limit is shorter
 * than the one a test gets as a whole, so that what fails is this expectation.
 */
export async function until(done: () => boolean, within = 4000) {
  const giveUp = performance.now() + within;
  while (!done() && performance.now() < giveUp) await new Promise((resolve) => setImmediate(resolve));
  expect(done()).toBe(true);
}

/** Press "Log in" and wait until the sign-in window shows the authorization server. */
export async function startLogin(tab: Tab) {
  const outcome = tab.login();
  const popup = tab.page.popups.at(-1)!;
  await until(() => popup.location.href !== '');
  return { outcome, popup, request: new URL(popup.location.href, tab.page.location.href) };
}

/**
 * Open public/callback.html at an address, the way the browser does when the authorization server
 * sends the user back: its own script runs. `opener` is the window that opened this one, if it
 * can be reached.
 */
export function openCallbackPage(href: string, opener: 'open' | 'closed' | 'none') {
  const html = readFileSync(new URL('../public/callback.html', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  expect(scripts).toHaveLength(1);
  const url = new URL(href);
  const did = {
    /** What it told the window that opened it, and which site it allowed to read that. */
    posted: [] as Array<{ data: { type: string } & Record<string, string>; readableBy: string }>,
    closedItself: false,
    /** Where it sent the browser instead. */
    wentTo: null as string | null,
  };
  const win = {
    opener: opener === 'none' ? null : {
      closed: opener === 'closed',
      postMessage(data: { type: string } & Record<string, string>, readableBy: string) { did.posted.push({ data, readableBy }); },
    },
    close() { did.closedItself = true; },
  };
  const loc = { search: url.search, origin: url.origin, replace(to: string) { did.wentTo = new URL(to, url).href; } };
  new Function('window', 'location', scripts[0][1])(win, loc);
  return did;
}
