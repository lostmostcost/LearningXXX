import { LAB_HOSTS } from './lms-lab-server.ts';

type Cookies = {
  get(origin: string): Promise<string>;
  set(origin: string, name: string, value: string): Promise<void>;
};

/** Re-route known logical HTTPS addresses without DNS or following a redirect. */
export function createLabTransport(service: { origin: string; key: string }, cookies: Cookies): typeof fetch {
  return (async (input: URL | string | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const logicalUrl = new URL(request.url);
    if (logicalUrl.protocol !== 'https:' || logicalUrl.port || logicalUrl.username || logicalUrl.password || !LAB_HOSTS.has(logicalUrl.hostname)) return new Response('LMS lab: blocked destination', { status: 403 });
    const headers = new Headers(request.headers);
    headers.delete('host');
    headers.delete('cookie');
    headers.set('x-lab-key', service.key);
    headers.set('x-lab-host', logicalUrl.hostname);
    const cookie = await cookies.get(logicalUrl.origin);
    if (cookie) headers.set("cookie", cookie);
    const bytes = request.body ? await request.arrayBuffer() : undefined;
    // Use an independently constructed URL so a path beginning with // cannot select another host.
    const local = new URL(service.origin);
    local.pathname = logicalUrl.pathname;
    local.search = logicalUrl.search;
    const response = await fetch(local, { method: request.method, headers, ...(bytes ? { body: bytes } : {}), signal: request.signal, redirect: 'manual' });
    for (const value of response.headers.getSetCookie()) {
      const pair = value.split(';', 1)[0]!;
      const equals = pair.indexOf('=');
      if (equals > 0) await cookies.set(logicalUrl.origin, pair.slice(0, equals), pair.slice(equals + 1));
    }
    const responseHeaders = new Headers(response.headers);
    responseHeaders.delete('set-cookie');
    const location = responseHeaders.get('location');
    if (location && response.status >= 301 && response.status <= 308) {
      const next = new URL(location, logicalUrl);
      if (next.protocol !== 'https:' || next.port || !LAB_HOSTS.has(next.hostname)) {
        await response.body?.cancel();
        return new Response('LMS lab: blocked redirect', { status: 403 });
      }
    }
    return new Response(response.body, { status: response.status, headers: responseHeaders });
  }) as typeof fetch;

}
