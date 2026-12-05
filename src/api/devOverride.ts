/**
 * Local development override for sign-in.
 *
 * On a developer's machine a git-ignored `oauth_config.local.json` next to
 * package.json can hold an owner-only OAuth 2.0 access token (or the client ID
 * of a dev consumer). It is fetched at RUNTIME from the Vite dev server, only
 * in a development build and only on a loopback host.
 *
 * It is deliberately not an import, not a VITE_* variable and not a file in
 * public/: none of this code — and never the token — ends up in a production
 * bundle. `npm run check:secrets` verifies that before every release.
 */
export interface DevOverride {
  accessToken?: string;
  clientId?: string;
  /** Another authorization server for `clientId` (both or neither): the local stand-in, for instance. */
  authorizeUrl?: string;
  tokenUrl?: string;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export async function loadDevOverride(): Promise<DevOverride | null> {
  if (!import.meta.env.DEV) return null;
  if (!LOOPBACK.has(location.hostname)) return null;
  try {
    const res = await fetch('/oauth_config.local.json', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    const out: DevOverride = {};
    if (typeof data?.accessToken === 'string' && data.accessToken.trim()) out.accessToken = data.accessToken.trim();
    if (typeof data?.clientId === 'string' && data.clientId.trim()) out.clientId = data.clientId.trim();
    if (typeof data?.authorizeUrl === 'string' && typeof data?.tokenUrl === 'string') {
      out.authorizeUrl = data.authorizeUrl;
      out.tokenUrl = data.tokenUrl;
    }
    return out.accessToken || out.clientId ? out : null;
  } catch {
    return null; // no local file: the normal case
  }
}
