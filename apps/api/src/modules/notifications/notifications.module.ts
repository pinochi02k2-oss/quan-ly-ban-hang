import { Module } from '@nestjs/common';
import { ListMyNotifications, MarkNotificationRead, NotificationRepository, NotifyApprovalEvent, NotifyFollowUpHandedToStaff } from './application/notifications';
import { PgNotificationRepository } from './infrastructure/pg-notification.repository';
import { NotificationsController } from './interface/http/notifications.controller';

/** In-app notifications (7.8). Fed by outbox consumers; email and other channels arrive behind a port later. */
@Module({
  controllers: [NotificationsController],
  providers: [{ provide: NotificationRepository, useClass: PgNotificationRepository }, NotifyApprovalEvent, NotifyFollowUpHandedToStaff, ListMyNotifications, MarkNotificationRead],
  exports: [NotifyApprovalEvent, NotifyFollowUpHandedToStaff],
})
export class NotificationsModule {}
