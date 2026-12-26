const rawApiBase = (typeof import.meta.env.VITE_API_URL === 'string'
  ? import.meta.env.VITE_API_URL
  : ''
).trim().replace(/\/+$/, '');

const rawWsBase = (typeof import.meta.env.VITE_WS_URL === 'string'
  ? import.meta.env.VITE_WS_URL
  : ''
).trim().replace(/\/+$/, '');

/**
 * Resolves a backend API path against VITE_API_URL when deployed split-origin (e.g. Vercel -> Render),
 * falling back to same-origin relative paths for local development and single-host preview.
 */
export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return rawApiBase ? `${rawApiBase}${normalizedPath}` : normalizedPath;
}

export function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'krikbuzz-live');
  }
  return fetch(apiUrl(path), {
    ...init,
    headers,
    credentials: init?.credentials ?? 'include',
  });
}

/**
 * Resolves the WebSocket gateway URL using VITE_WS_URL (preferred in split-origin production),
 * deriving ws/wss from VITE_API_URL if only the API URL is set, or falling back to same-origin /ws.
 */
export function buildWsUrl(matchId: string, since: number): string {
  const params = new URLSearchParams({
    matchId,
    since: String(since),
  });

  if (rawWsBase) {
    const endpoint = rawWsBase.endsWith('/ws') ? rawWsBase : `${rawWsBase}/ws`;
    return `${endpoint}?${params.toString()}`;
  }

  if (rawApiBase) {
    try {
      const parsed = new URL(rawApiBase);
      const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${wsProtocol}//${parsed.host}/ws?${params.toString()}`;
    } catch {
      // Fall through to same-origin fallback if VITE_API_URL is not an absolute URL.
    }
  }

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws?${params.toString()}`;
}
