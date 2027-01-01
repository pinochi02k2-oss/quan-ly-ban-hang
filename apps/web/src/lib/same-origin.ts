/** The names of this machine: the only addresses that may be used without encryption (development and the end-to-end tests). */
const THIS_MACHINE: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * CSRF defence: whether the page that sent a request came from the address to which the browser sent it. That address is the `Host` header;
 * a page of another site can set neither header. The address that the server knows for itself does not do: behind a load balancer it is the
 * container's own, so every login was refused (staging, 2027-01-01). Whatever stands in front must pass `Host` on unchanged.
 */
export function isSameOrigin(origin: string | null, host: string | null): boolean {
  if (!origin || !host || !URL.canParse(origin)) return false; // a page without an address sends the word "null"
  const from = new URL(origin);
  if (from.origin !== origin || from.host !== host.toLowerCase()) return false;
  return from.protocol === 'https:' || (from.protocol === 'http:' && THIS_MACHINE.has(from.hostname));
}
