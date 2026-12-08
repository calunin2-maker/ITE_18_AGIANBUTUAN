import {
  Controller,
  Get,
  Module,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AccessGuard, AuthenticatedRequest, Roles } from '../auth/access.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { BookingWorkflowsController } from './booking-workflows';
import { DisruptionsController } from './disruptions';
import { PaymentsController } from './payments';
import { ReschedulingController } from './rescheduling';
import { actor, one, uuid } from './workflow-db';

@Controller('notifications')
@UseGuards(AccessGuard)
@Roles('Tourist', 'Provider', 'Administrator')
class NotificationsController {
  constructor(private readonly db: Database) {}

  @Get()
  list(@Req() request: AuthenticatedRequest) {
    const user = actor(request);
    return this.db
      .$queryRaw`SELECT * FROM notifications WHERE recipient_user_id=${user.id}::uuid
      ORDER BY created_at DESC,id LIMIT 100`;
  }

  @Post(':id/read')
  read(@Req() request: AuthenticatedRequest, @Param('id') value: string) {
    const user = actor(request);
    const id = uuid(value, 'id');
    return one(
      this.db,
      Prisma.sql`UPDATE notifications SET read_at=COALESCE(read_at,now())
      WHERE id=${id}::uuid AND recipient_user_id=${user.id}::uuid RETURNING *`,
      'Notification',
    );
  }
}

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [
    BookingWorkflowsController,
    DisruptionsController,
    ReschedulingController,
    PaymentsController,
    NotificationsController,
  ],
})
export class WorkflowsModule {}
