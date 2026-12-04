import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, SelfScoped, TenantCollection, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { ListMyNotifications, MarkNotificationRead } from '../../application/notifications';

const listQuery = z.object({
  unread: z.enum(['true', 'false']).default('false'),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

/** The caller's own in-app notifications in the current shop (any member; no permission needed to read one's own). */
@ApiTags('notifications')
@ApiProblems(400, 401, 404)
@Controller()
export class NotificationsController {
  constructor(
    private readonly listMine: ListMyNotifications,
    private readonly mark: MarkNotificationRead,
  ) {}

  @Get('notifications')
  @TenantCollection()
  list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const q = parseInput(listQuery, query);
    return this.listMine.execute(auth, { unreadOnly: q.unread === 'true', limit: q.limit });
  }

  /** 404 for another user's or another shop's notification. */
  @Post('notifications/:id/read')
  @HttpCode(200)
  @TenantResource('notification')
  read(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.mark.one(auth, id);
  }

  @Post('notifications/read-all')
  @HttpCode(200)
  @SelfScoped()
  readAll(@Auth() auth: AuthContext) {
    return this.mark.all(auth);
  }
}
