import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AccessGuard, AuthenticatedRequest, Roles } from '../auth/access.guard';
import { Database } from '../database';
import {
  actor,
  booking,
  calendarDate,
  clock,
  input,
  inserted,
  notify,
  one,
  optionalText,
  providerOrAdmin,
  Row,
  text,
  uuid,
} from './workflow-db';

@Controller()
@UseGuards(AccessGuard)
export class BookingWorkflowsController {
  constructor(private readonly db: Database) {}

  @Post('external-booking-requests')
  @Roles('Tourist')
  async submit(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    const user = actor(request);
    const data = input(body);
    const serviceId = uuid(data.serviceId, 'serviceId');
    const reference = text(data.externalReference, 'externalReference', 150);
    const date = calendarDate(data.scheduledDate, 'scheduledDate');
    const time = clock(data.scheduledTime);
    return this.db.$transaction(async (tx) => {
      const listing = await one<Row & { user_id: string }>(
        tx,
        Prisma.sql`
        SELECT s.id,p.user_id FROM services s JOIN providers p ON p.id=s.provider_id
        WHERE s.id=${serviceId}::uuid`,
        'Service',
      );
      const link = await inserted(
        tx,
        Prisma.sql`
        INSERT INTO booking_link_requests (tourist_id,service_id,external_reference,scheduled_date,scheduled_time)
        VALUES (${user.id}::uuid,${serviceId}::uuid,${reference},${date}::date,${time}::time)
        ON CONFLICT DO NOTHING RETURNING *`,
        'This external reference has already been submitted for the service',
      );
      await notify(
        tx,
        listing.user_id,
        'External booking submitted',
        'A tourist submitted a booking for your verification.',
      );
      return link;
    });
  }

  @Get('external-booking-requests')
  @Roles('Tourist', 'Provider')
  links(@Req() request: AuthenticatedRequest) {
    const user = actor(request);
    return this.db.$queryRaw`SELECT l.* FROM booking_link_requests l
      JOIN services s ON s.id=l.service_id JOIN providers p ON p.id=s.provider_id
      WHERE ${user.role === 'Tourist'} AND l.tourist_id=${user.id}::uuid
         OR ${user.role === 'Provider'} AND p.user_id=${user.id}::uuid
      ORDER BY l.created_at DESC, l.id LIMIT 100`;
  }

  @Post('external-booking-requests/:id/review')
  @Roles('Provider')
  async review(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Body() body: unknown,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    const decision = input(body).status;
    if (decision !== 'Approved' && decision !== 'Rejected')
      throw new BadRequestException('Use Approved or Rejected');
    return this.db.$transaction(async (tx) => {
      const link = await one<Row & { tourist_id: string; status: string }>(
        tx,
        Prisma.sql`
        SELECT l.* FROM booking_link_requests l JOIN services s ON s.id=l.service_id
        JOIN providers p ON p.id=s.provider_id WHERE l.id=${id}::uuid AND p.user_id=${user.id}::uuid
        FOR UPDATE OF l FOR SHARE OF s`,
        'External booking request',
      );
      if (link.status !== 'Pending')
        throw new ConflictException('This request has already been reviewed');
      let bookingId: string | null = null;
      if (decision === 'Approved') {
        const created = await one(
          tx,
          Prisma.sql`
          INSERT INTO bookings (tourist_id,service_id,booking_status_id,scheduled_date,scheduled_time,total_amount,booking_source,updated_at)
          SELECT l.tourist_id,l.service_id,bs.id,l.scheduled_date,l.scheduled_time,s.price,'EXTERNAL',now()
          FROM booking_link_requests l JOIN services s ON s.id=l.service_id
          JOIN booking_statuses bs ON bs.name='Confirmed' WHERE l.id=${id}::uuid RETURNING id`,
          'Booking',
        );
        bookingId = created.id;
      }
      const result = await one(
        tx,
        Prisma.sql`UPDATE booking_link_requests
        SET status=${decision},reviewer_id=${user.id}::uuid,booking_id=${bookingId}::uuid,reviewed_at=now()
        WHERE id=${id}::uuid RETURNING *`,
        'External booking request',
      );
      await notify(
        tx,
        link.tourist_id,
        'External booking reviewed',
        `Your external booking request was ${decision.toLowerCase()}.`,
      );
      return result;
    });
  }

  @Post('bookings/:id/status')
  @Roles('Tourist', 'Provider', 'Administrator')
  async changeStatus(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Body() body: unknown,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    const target = input(body).status;
    if (
      target !== 'Confirmed' &&
      target !== 'Cancelled' &&
      target !== 'Completed'
    ) {
      throw new BadRequestException('Use Confirmed, Cancelled, or Completed');
    }
    return this.db.$transaction(async (tx) => {
      const current = await booking(tx, id, user);
      if (target !== 'Cancelled' || user.role !== 'Tourist')
        providerOrAdmin(user, current.provider_user_id);
      if (current.status === target) return { id, status: target };
      const allowed =
        (current.status === 'Pending' &&
          (target === 'Confirmed' || target === 'Cancelled')) ||
        (current.status === 'Confirmed' &&
          (target === 'Completed' || target === 'Cancelled'));
      if (!allowed)
        throw new ConflictException(
          'This booking cannot make that status change',
        );
      if (target === 'Cancelled' || target === 'Completed') {
        const [open] = await tx.$queryRaw<
          Row[]
        >`SELECT r.id FROM rescheduling_requests r
          JOIN affected_bookings a ON a.id=r.affected_booking_id
          WHERE a.booking_id=${id}::uuid AND r.closed_at IS NULL LIMIT 1`;
        if (open)
          throw new ConflictException(
            'Close the open rescheduling request first',
          );
      }
      if (target === 'Cancelled') {
        const [paid] = await tx.$queryRaw<Row[]>`SELECT id FROM payments
          WHERE booking_id=${id}::uuid AND status='Paid' LIMIT 1`;
        if (paid)
          throw new ConflictException(
            'Refund paid transactions before cancelling',
          );
        const failed = await tx.$queryRaw<
          Row[]
        >`UPDATE payments SET status='Failed',updated_at=now()
          WHERE booking_id=${id}::uuid AND status='Pending' RETURNING id`;
        for (const payment of failed) {
          await tx.$executeRaw`INSERT INTO payment_logs
            (payment_id,performed_by_user_id,previous_status,new_status,event_type)
            VALUES (${payment.id}::uuid,${user.id}::uuid,'Pending','Failed','Booking cancelled')`;
        }
      }
      if (target === 'Completed') {
        const [future] = await tx.$queryRaw<Row[]>`SELECT id FROM bookings
          WHERE id=${id}::uuid AND scheduled_date > (now() AT TIME ZONE 'Asia/Manila')::date`;
        if (future)
          throw new ConflictException('The scheduled date has not arrived');
      }
      await tx.$executeRaw`UPDATE bookings SET booking_status_id=(SELECT id FROM booking_statuses WHERE name=${target}),
        updated_at=now() WHERE id=${id}::uuid`;
      const recipient =
        user.id === current.tourist_id
          ? current.provider_user_id
          : current.tourist_id;
      await notify(
        tx,
        recipient,
        'Booking status changed',
        `The booking is now ${target.toLowerCase()}.`,
      );
      return { id, status: target };
    });
  }

  @Post('bookings/:id/feedback')
  @Roles('Tourist')
  async feedback(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Body() body: unknown,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    const data = input(body);
    const rating = data.rating;
    if (
      typeof rating !== 'number' ||
      !Number.isInteger(rating) ||
      rating < 1 ||
      rating > 5
    ) {
      throw new BadRequestException('rating must be an integer from 1 to 5');
    }
    const comments = optionalText(data.comments, 'comments', 3000);
    return this.db.$transaction(async (tx) => {
      const current = await booking(tx, id, user);
      if (current.status !== 'Completed')
        throw new ConflictException('Feedback requires a completed booking');
      const result = await inserted(
        tx,
        Prisma.sql`
        INSERT INTO feedback (booking_id,rating,comments) VALUES (${id}::uuid,${rating}::smallint,${comments})
        ON CONFLICT (booking_id) DO NOTHING RETURNING *`,
        'This booking already has feedback',
      );
      await notify(
        tx,
        current.provider_user_id,
        'New feedback',
        'A tourist left feedback on a completed booking.',
      );
      return result;
    });
  }

  @Get('bookings/:id/feedback')
  @Roles('Tourist', 'Provider', 'Administrator')
  async readFeedback(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
  ) {
    const id = uuid(value, 'id');
    return this.db.$transaction(async (tx) => {
      await booking(tx, id, actor(request));
      return one(
        tx,
        Prisma.sql`SELECT * FROM feedback WHERE booking_id=${id}::uuid`,
        'Feedback',
      );
    });
  }
}
