import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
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
  Actor,
  booking,
  calendarDate,
  clock,
  decimal,
  input,
  inserted,
  notify,
  one,
  optionalText,
  Row,
  text,
  Tx,
  uuid,
} from './workflow-db';

type RequestRow = Row & { status: string; booking_id: string };
type OfferRow = Row & {
  alternative_date: Date;
  alternative_time: Date | null;
  alternative_location: string | null;
  additional_cost: Prisma.Decimal;
};

async function lockRequest(tx: Tx, id: string, user: Actor) {
  const link = await one<RequestRow>(
    tx,
    Prisma.sql`SELECT r.id,r.status,a.booking_id
    FROM rescheduling_requests r JOIN affected_bookings a ON a.id=r.affected_booking_id
    WHERE r.id=${id}::uuid`,
    'Rescheduling request',
  );
  const current = await booking(tx, link.booking_id, user);
  const job = await one<RequestRow>(
    tx,
    Prisma.sql`SELECT *,${link.booking_id}::uuid AS booking_id
    FROM rescheduling_requests WHERE id=${id}::uuid FOR UPDATE`,
    'Rescheduling request',
  );
  return { job, current };
}

async function ensureAvailable(tx: Tx, serviceId: string, date: string) {
  const service = await one<Row & { is_active: boolean }>(
    tx,
    Prisma.sql`SELECT id,is_active FROM services WHERE id=${serviceId}::uuid FOR SHARE`,
    'Service',
  );
  const [block] = await tx.$queryRaw<
    Row[]
  >`SELECT id FROM service_availability_blocks
    WHERE service_id=${serviceId}::uuid AND ended_at IS NULL AND ${date}::date BETWEEN starts_on AND ends_on LIMIT 1`;
  if (!service.is_active || block)
    throw new ConflictException('Service is unavailable on the proposed date');
  const [{ valid }] = await tx.$queryRaw<
    { valid: boolean }[]
  >`SELECT ${date}::date >= (now() AT TIME ZONE 'Asia/Manila')::date AS valid`;
  if (!valid) throw new ConflictException('The proposed date has passed');
}

@Controller('rescheduling-requests')
@UseGuards(AccessGuard)
export class ReschedulingController {
  constructor(private readonly db: Database) {}

  @Post()
  @Roles('Tourist')
  async create(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    const user = actor(request);
    const data = input(body);
    const affectedId = uuid(data.affectedBookingId, 'affectedBookingId');
    const reason = text(data.reason, 'reason', 3000);
    return this.db.$transaction(async (tx) => {
      const affected = await one<Row & { booking_id: string }>(
        tx,
        Prisma.sql`
        SELECT id,booking_id FROM affected_bookings WHERE id=${affectedId}::uuid`,
        'Affected booking',
      );
      const current = await booking(tx, affected.booking_id, user);
      if (current.tourist_id !== user.id) throw new ForbiddenException();
      if (current.status !== 'Pending' && current.status !== 'Confirmed')
        throw new ConflictException('Booking is closed');
      const result = await inserted(
        tx,
        Prisma.sql`
        INSERT INTO rescheduling_requests (affected_booking_id,requested_by_user_id,request_reason)
        VALUES (${affectedId}::uuid,${user.id}::uuid,${reason}) ON CONFLICT DO NOTHING RETURNING *`,
        'There is already an active request',
      );
      await notify(
        tx,
        current.provider_user_id,
        'Rescheduling requested',
        'A tourist requested a new schedule for an affected booking.',
      );
      return result;
    });
  }

  @Get()
  @Roles('Tourist', 'Provider', 'Administrator')
  list(@Req() request: AuthenticatedRequest) {
    const user = actor(request);
    return this.db
      .$queryRaw`SELECT r.*,b.id AS booking_id FROM rescheduling_requests r
      JOIN affected_bookings a ON a.id=r.affected_booking_id JOIN bookings b ON b.id=a.booking_id
      JOIN services s ON s.id=b.service_id JOIN providers p ON p.id=s.provider_id
      WHERE b.tourist_id=${user.id}::uuid OR p.user_id=${user.id}::uuid OR ${user.role === 'Administrator'}
      ORDER BY r.created_at DESC,r.id LIMIT 100`;
  }

  @Get(':id/offers')
  @Roles('Tourist', 'Provider', 'Administrator')
  offers(@Req() request: AuthenticatedRequest, @Param('id') value: string) {
    const id = uuid(value, 'id');
    return this.db.$transaction(async (tx) => {
      await lockRequest(tx, id, actor(request));
      return tx.$queryRaw`SELECT * FROM rescheduling_offers WHERE rescheduling_request_id=${id}::uuid ORDER BY created_at,id`;
    });
  }

  @Post(':id/offers')
  @Roles('Provider')
  async propose(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Body() body: unknown,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    const data = input(body);
    const date = calendarDate(data.alternativeDate, 'alternativeDate');
    const time = clock(data.alternativeTime);
    const location = optionalText(
      data.alternativeLocation,
      'alternativeLocation',
      3000,
    );
    const extra = decimal(data.additionalCost ?? '0', 'additionalCost');
    const remarks = optionalText(data.remarks, 'remarks', 3000);
    return this.db.$transaction(async (tx) => {
      const { current, job } = await lockRequest(tx, id, user);
      if (current.provider_user_id !== user.id) throw new ForbiddenException();
      if (job.status !== 'Pending' && job.status !== 'In Progress')
        throw new ConflictException('This request cannot accept new offers');
      await ensureAvailable(tx, current.service_id, date);
      const result = await one(
        tx,
        Prisma.sql`
        INSERT INTO rescheduling_offers
          (rescheduling_request_id,proposed_by_user_id,alternative_date,alternative_time,alternative_location,additional_cost,remarks)
        VALUES (${id}::uuid,${user.id}::uuid,${date}::date,${time}::time,${location},${extra},${remarks}) RETURNING *`,
        'Offer',
      );
      await tx.$executeRaw`UPDATE rescheduling_requests SET status='In Progress',updated_at=now() WHERE id=${id}::uuid`;
      await notify(
        tx,
        current.tourist_id,
        'Rescheduling offer',
        'The provider proposed a new schedule.',
      );
      return result;
    });
  }

  @Post(':id/offers/:offerId/decision')
  @Roles('Tourist', 'Provider')
  async decide(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Param('offerId') offerValue: string,
    @Body() body: unknown,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    const offerId = uuid(offerValue, 'offerId');
    const decision = input(body).status;
    if (
      user.role === 'Tourist'
        ? decision !== 'Accepted' && decision !== 'Rejected'
        : decision !== 'Withdrawn'
    ) {
      throw new BadRequestException(
        'Tourists can accept or reject and providers can withdraw an offer',
      );
    }
    return this.db.$transaction(async (tx) => {
      const { current, job } = await lockRequest(tx, id, user);
      if (job.status !== 'In Progress')
        throw new ConflictException(
          'This request does not have offers awaiting a decision',
        );
      if (decision === 'Accepted') {
        const offer = await one<OfferRow>(
          tx,
          Prisma.sql`SELECT * FROM rescheduling_offers
          WHERE id=${offerId}::uuid AND rescheduling_request_id=${id}::uuid AND status='Pending'`,
          'Pending offer',
        );
        await ensureAvailable(
          tx,
          current.service_id,
          offer.alternative_date.toISOString().slice(0, 10),
        );
      }
      const result = await one(
        tx,
        Prisma.sql`
        UPDATE rescheduling_offers SET status=${decision},accepted_at=CASE WHEN ${decision}='Accepted' THEN now() ELSE NULL END
        WHERE id=${offerId}::uuid AND rescheduling_request_id=${id}::uuid AND status='Pending' RETURNING *`,
        'Pending offer',
      );
      if (decision === 'Accepted') {
        await tx.$executeRaw`UPDATE rescheduling_requests SET status='Accepted',updated_at=now() WHERE id=${id}::uuid`;
        await tx.$executeRaw`UPDATE rescheduling_offers SET status='Expired'
          WHERE rescheduling_request_id=${id}::uuid AND status='Pending'`;
      }
      const recipient =
        user.role === 'Tourist' ? current.provider_user_id : current.tourist_id;
      await notify(
        tx,
        recipient,
        'Rescheduling offer updated',
        `An offer was ${String(decision).toLowerCase()}.`,
      );
      return result;
    });
  }

  @Post(':id/confirm')
  @Roles('Provider')
  async confirm(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    return this.db.$transaction(async (tx) => {
      const { current, job } = await lockRequest(tx, id, user);
      if (current.provider_user_id !== user.id) throw new ForbiddenException();
      if (job.status !== 'Accepted')
        throw new ConflictException('Only an accepted offer can be confirmed');
      const offer = await one<OfferRow>(
        tx,
        Prisma.sql`SELECT * FROM rescheduling_offers
        WHERE rescheduling_request_id=${id}::uuid AND status='Accepted'`,
        'Accepted offer',
      );
      await ensureAvailable(
        tx,
        current.service_id,
        offer.alternative_date.toISOString().slice(0, 10),
      );
      if (
        current.total_amount
          .plus(offer.additional_cost)
          .greaterThan('9999999999.99')
      ) {
        throw new ConflictException(
          'The adjusted total exceeds the supported maximum',
        );
      }
      const result = await one(
        tx,
        Prisma.sql`
        INSERT INTO booking_reschedule_history (booking_id,rescheduling_offer_id,previous_date,previous_time,new_date,new_time,changed_by_user_id)
        SELECT b.id,o.id,b.scheduled_date,b.scheduled_time,o.alternative_date,o.alternative_time,${user.id}::uuid
        FROM bookings b CROSS JOIN rescheduling_offers o
        WHERE b.id=${current.id}::uuid AND o.id=${offer.id}::uuid RETURNING *`,
        'Reschedule history',
      );
      await tx.$executeRaw`UPDATE bookings b SET scheduled_date=o.alternative_date,scheduled_time=o.alternative_time,
        scheduled_location=COALESCE(o.alternative_location,b.scheduled_location),total_amount=b.total_amount+o.additional_cost,updated_at=now()
        FROM rescheduling_offers o WHERE b.id=${current.id}::uuid AND o.id=${offer.id}::uuid`;
      await tx.$executeRaw`UPDATE rescheduling_requests SET status='Completed',closed_at=now(),updated_at=now() WHERE id=${id}::uuid`;
      await notify(
        tx,
        current.tourist_id,
        'Booking rescheduled',
        'The provider confirmed your new booking schedule.',
      );
      return result;
    });
  }

  @Post(':id/close')
  @Roles('Tourist', 'Provider', 'Administrator')
  async close(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Body() body: unknown,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    const target = input(body).status;
    if (
      target !== (user.role === 'Tourist' ? 'Cancelled' : 'Rejected') &&
      !(user.role === 'Administrator' && target === 'Expired')
    ) {
      throw new BadRequestException('Invalid closing status for your role');
    }
    return this.db.$transaction(async (tx) => {
      const { current, job } = await lockRequest(tx, id, user);
      if (
        job.status !== 'Pending' &&
        job.status !== 'In Progress' &&
        !(job.status === 'Accepted' && target === 'Expired')
      ) {
        throw new ConflictException(
          'This request cannot be closed with that status',
        );
      }
      await tx.$executeRaw`UPDATE rescheduling_offers SET status='Expired'
        WHERE rescheduling_request_id=${id}::uuid AND status='Pending'`;
      const result = await one(
        tx,
        Prisma.sql`UPDATE rescheduling_requests SET status=${target},closed_at=now(),updated_at=now()
        WHERE id=${id}::uuid RETURNING *`,
        'Rescheduling request',
      );
      await notify(
        tx,
        user.role === 'Tourist' ? current.provider_user_id : current.tourist_id,
        'Rescheduling request closed',
        `The request was ${String(target).toLowerCase()}.`,
      );
      return result;
    });
  }
}
