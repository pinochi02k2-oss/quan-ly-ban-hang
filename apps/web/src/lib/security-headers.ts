/**
 * SR-01: the Content-Security-Policy of the web app. Everything is same-origin (the browser only talks to the
 * BFF); no third-party scripts, frames, objects or form targets. Next.js renders inline bootstrap scripts and
 * styles, so 'unsafe-inline' stays until nonces are wired; development also needs 'unsafe-eval' (React refresh).
 */
export function contentSecurityPolicy(production: boolean): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${production ? '' : " 'unsafe-eval'"}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self'${production ? '' : ' ws:'}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
