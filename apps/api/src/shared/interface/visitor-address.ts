import { createHash, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../../config';
import { networkOf } from '../domain/network-address';

/** The visitor's address, as the web passes it on, and the secret that shows that the web said it. Lower case, as Node gives them. */
const VISITOR = 'x-lsc-visitor';
const PROOF = 'x-lsc-web-proof';

/** Hashed first, so that neither the time nor an error shows how long the secret is. */
const digest = (text: string) => createHash('sha256').update(text).digest();

/**
 * Whom a limit by address counts (SECURITY_AND_PRIVACY §3.1). Every call from the web comes from one address, so the web says for whom it
 * calls, and is believed only with the right proof. In every other case the connection counts, as if nothing had been said: a limit never
 * goes away. The names of visitors begin with `visitor:`, so they never meet the one of a connection.
 */
@Injectable()
export class VisitorAddress {
  private readonly logger = new Logger('VisitorAddress');
  private readonly secret: Buffer | null;
  private reported = false;

  constructor(@Inject(APP_CONFIG) config: Pick<AppConfig, 'WEB_API_SECRET'>) {
    this.secret = config.WEB_API_SECRET ? digest(config.WEB_API_SECRET) : null;
  }

  /** What to put into the name of a counter. Nothing of it may be logged. */
  counterOf(req: Request): string {
    const network = this.fromTheWeb(req) ? networkOf(req.header(VISITOR) ?? '') : null;
    return network === null ? (req.ip ?? 'unknown') : `visitor:${network}`;
  }

  private fromTheWeb(req: Request): boolean {
    const proof = req.header(PROOF);
    if (!this.secret || proof === undefined) return false;
    if (timingSafeEqual(digest(proof), this.secret)) return true;
    // Once for each start: otherwise nobody would notice that all visitors share one counter again, and anybody could fill the log.
    if (!this.reported) this.logger.warn('A call came with a wrong proof of the web. It counts by its connection. If the web sent it, WEB_API_SECRET differs between the web and the API.');
    this.reported = true;
    return false;
  }
}
