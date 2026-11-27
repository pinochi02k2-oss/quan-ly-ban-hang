import type { INestApplication } from '@nestjs/common';

/** HTTP hardening shared by main.ts and the test harness. */
export function configureApp(app: INestApplication): INestApplication {
  const http = app.getHttpAdapter().getInstance();
  http.disable?.('x-powered-by');
  http.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.enableShutdownHooks();
  return app;
}
