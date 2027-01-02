import 'server-only';
import { isIP } from 'node:net';

const MIN_SECRET = 32;
const MAX_PROXIES = 10;

let warned = false;
/** Once for each start, and never with a value. */
function warnOnce(text: string): void {
  if (!warned) console.warn(text);
  warned = true;
}

/** Both settings, or null: with one of them alone nobody could be named. */
function settings(): { secret: string; proxies: number } | null {
  const secret = process.env.WEB_API_SECRET ?? '';
  const typed = process.env.LSC_TRUSTED_PROXIES ?? '';
  if (secret === '' && typed === '') return null;
  const proxies = /^\d{1,2}$/.test(typed) ? Number(typed) : 0;
  if (secret.length >= MIN_SECRET && proxies >= 1 && proxies <= MAX_PROXIES) return { secret, proxies };
  warnOnce(`The API does not hear who the visitor is, so its limits count all visitors as one: WEB_API_SECRET needs ${MIN_SECRET} characters, and LSC_TRUSTED_PROXIES a whole number from 1 to ${MAX_PROXIES}.`);
  return null;
}

/**
 * Tells the API for whom the web calls, so its limits count visitors (SECURITY_AND_PRIVACY §3.1). Each of our own proxies in front of the
 * web adds the address that it sees to the end of `X-Forwarded-For`, so with N of them the visitor is the Nth entry from the end. What
 * stands before it comes from the visitor and is never looked at. Without a plain address there, nobody is named.
 */
export function visitorHeaders(incoming: Headers): Record<string, string> {
  const set = settings();
  const visitor = set && incoming.get('x-forwarded-for')?.split(',').at(-set.proxies)?.trim();
  return set && visitor && isIP(visitor) ? { 'X-LSC-Visitor': visitor, 'X-LSC-Web-Proof': set.secret } : {};
}
