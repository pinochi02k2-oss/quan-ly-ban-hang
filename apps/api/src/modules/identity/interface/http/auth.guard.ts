import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import type { Permission } from '../../../../shared/domain/permissions';
import { IS_PUBLIC, MFA_ENROLLMENT_ALLOWED, REQUIRED_PERMISSIONS } from '../../../../shared/interface/decorators';
import { AuthenticateRequest } from '../../application/use-cases/authenticate-request';

/** Global guard: reads route metadata and delegates every decision to the AuthenticateRequest use case. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authenticate: AuthenticateRequest,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<Request & { auth?: AuthContext }>();
    const header = req.header('authorization');
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    req.auth = await this.authenticate.execute(token, {
      enrollmentRoute: this.reflector.getAllAndOverride<boolean | undefined>(MFA_ENROLLMENT_ALLOWED, targets) ?? false,
      required: this.reflector.getAllAndOverride<Permission[] | undefined>(REQUIRED_PERMISSIONS, targets) ?? [],
      requestedTenantId: req.header('x-tenant-id') || undefined,
      method: req.method,
      path: req.path,
    });
    return true;
  }
}
