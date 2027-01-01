import { Catch, HttpException, Logger, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppError, type ErrorKind } from '../application/errors';

const KIND_STATUS: Record<ErrorKind, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  VALIDATION: 400,
  PRECONDITION_FAILED: 412,
  PRECONDITION_REQUIRED: 428,
  RATE_LIMITED: 429,
};

const STATUS_CODE: Record<number, string> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  412: 'PRECONDITION_FAILED',
  413: 'PAYLOAD_TOO_LARGE',
  428: 'PRECONDITION_REQUIRED',
  429: 'RATE_LIMITED',
};

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: string;
  requestId?: string;
  errors?: unknown[];
  meta?: Record<string, unknown>;
}

/** What PostgreSQL says to a text with a zero byte, in a text column and in JSON. Only the caller can have sent it, and no name or note has one. */
const ZERO_BYTE = ['22021', '22P05'];

function statusOf(exception: unknown): number | undefined {
  if (exception instanceof HttpException) return exception.getStatus();
  return exception instanceof Error && 'code' in exception && ZERO_BYTE.includes(String(exception.code)) ? 400 : undefined;
}

export function toProblem(exception: unknown): ProblemDetails {
  if (exception instanceof AppError) {
    const { issues, ...meta } = exception.details;
    return {
      type: `https://errors.lsc.example/${exception.code}`,
      title: exception.code,
      status: KIND_STATUS[exception.kind],
      code: exception.code,
      ...(issues ? { errors: issues } : {}),
      ...(Object.keys(meta).length ? { meta } : {}),
    };
  }
  const status = statusOf(exception);
  if (status) {
    const code = STATUS_CODE[status] ?? `HTTP_${status}`;
    return { type: `https://errors.lsc.example/${code}`, title: code, status, code };
  }
  return { type: 'https://errors.lsc.example/INTERNAL_ERROR', title: 'INTERNAL_ERROR', status: 500, code: 'INTERNAL_ERROR' };
}

/** Renders every error as RFC 9457 problem+json. Internal details are logged, never returned. */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request & { id?: string }>();
    const problem = { ...toProblem(exception), requestId: req.id };
    if (problem.status >= 500) {
      this.logger.error({ requestId: req.id, err: exception instanceof Error ? exception.stack : String(exception) });
    }
    const retryAfter = problem.meta?.retryAfterSeconds;
    if (typeof retryAfter === 'number') res.setHeader('Retry-After', String(retryAfter));
    res.status(problem.status).type('application/problem+json').json(problem);
  }
}
