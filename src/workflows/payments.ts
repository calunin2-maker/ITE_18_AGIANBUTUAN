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
  booking,
  decimal,
  input,
  notify,
  one,
  Row,
  uuid,
} from './workflow-db';

function logPayment(
  db: Prisma.TransactionClient,
  id: string,
  userId: string,
  before: string | null,
  after: string,
  event: string,
) {
  return db.$executeRaw`INSERT INTO payment_logs (payment_id,performed_by_user_id,previous_status,new_status,event_type)
    VALUES (${id}::uuid,${userId}::uuid,${before},${after},${event})`;
}

@Controller()
@UseGuards(AccessGuard)
export class PaymentsController {
  constructor(private readonly db: Database) {}

  @Get('payment-options')
  @Roles('Tourist', 'Provider', 'Administrator')
  async options() {
    const [methods, modes] = await Promise.all([
      this.db
        .$queryRaw`SELECT id,name FROM payment_methods WHERE is_active ORDER BY name`,
      this.db.$queryRaw`SELECT id,name FROM payment_modes ORDER BY name`,
    ]);
    return { methods, modes, simulated: true };
  }

  @Post('commission-rates')
  @Roles('Administrator')
  async commission(
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
  ) {
    const user = actor(request);
    const rate = decimal(input(body).ratePercentage, 'ratePercentage');
    if (rate.greaterThan(100))
      throw new BadRequestException('ratePercentage must be between 0 and 100');
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE commission_rates IN SHARE ROW EXCLUSIVE MODE`;
      await tx.$executeRaw`UPDATE commission_rates SET effective_until=GREATEST(effective_from,statement_timestamp()) WHERE effective_until IS NULL`;
      return one(
        tx,
        Prisma.sql`INSERT INTO commission_rates (rate_percentage,created_by_user_id,effective_from)
        VALUES (${rate},${user.id}::uuid,statement_timestamp()) RETURNING *`,
        'Commission rate',
      );
    });
  }

  @Get('commission-rates')
  @Roles('Administrator')
  commissions() {
    return this.db
      .$queryRaw`SELECT * FROM commission_rates ORDER BY effective_from DESC,id LIMIT 100`;
  }

  @Post('bookings/:id/payments')
  @Roles('Tourist')
  async create(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Body() body: unknown,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    const data = input(body);
    const method = uuid(data.paymentMethodId, 'paymentMethodId');
    const mode = uuid(data.paymentModeId, 'paymentModeId');
    const amount = decimal(data.amount, 'amount');
    if (!amount.isPositive() || amount.isZero())
      throw new BadRequestException('amount must be greater than zero');
    return this.db.$transaction(async (tx) => {
      const current = await booking(tx, id, user);
      if (current.status !== 'Confirmed')
        throw new ConflictException('Payments require a confirmed booking');
      const [{ paid }] = await tx.$queryRaw<
        { paid: Prisma.Decimal }[]
      >`SELECT COALESCE(sum(amount),0) AS paid FROM payments
        WHERE booking_id=${id}::uuid AND status='Paid'`;
      if (amount.plus(paid).greaterThan(current.total_amount))
        throw new ConflictException('Payment exceeds the remaining balance');
      const payment = await one(
        tx,
        Prisma.sql`
        INSERT INTO payments (booking_id,payment_method_id,payment_mode_id,amount)
        SELECT ${id}::uuid,m.id,o.id,${amount} FROM payment_methods m CROSS JOIN payment_modes o
        WHERE m.id=${method}::uuid AND m.is_active AND o.id=${mode}::uuid RETURNING *`,
        'Active payment method or mode',
      );
      await logPayment(
        tx,
        payment.id,
        user.id,
        null,
        'Pending',
        'Payment created',
      );
      await notify(
        tx,
        current.provider_user_id,
        'Simulated payment created',
        'A tourist recorded a simulated payment attempt.',
      );
      return payment;
    });
  }

  @Get('bookings/:id/payments')
  @Roles('Tourist', 'Provider', 'Administrator')
  async list(@Req() request: AuthenticatedRequest, @Param('id') value: string) {
    const id = uuid(value, 'id');
    return this.db.$transaction(async (tx) => {
      const current = await booking(tx, id, actor(request));
      const [{ paid }] = await tx.$queryRaw<
        { paid: Prisma.Decimal }[]
      >`SELECT COALESCE(sum(amount),0) AS paid FROM payments
        WHERE booking_id=${id}::uuid AND status='Paid'`;
      const payments =
        await tx.$queryRaw`SELECT p.*,m.name AS method,o.name AS mode
        FROM payments p JOIN payment_methods m ON m.id=p.payment_method_id JOIN payment_modes o ON o.id=p.payment_mode_id
        WHERE p.booking_id=${id}::uuid ORDER BY p.created_at DESC,p.id LIMIT 100`;
      return {
        simulated: true,
        totalPaid: paid.toFixed(2),
        balance: current.total_amount.minus(paid).toFixed(2),
        payments,
      };
    });
  }

  @Get('bookings/:id/payments/:paymentId')
  @Roles('Tourist', 'Provider', 'Administrator')
  async details(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Param('paymentId') paymentValue: string,
  ) {
    const id = uuid(value, 'id');
    const paymentId = uuid(paymentValue, 'paymentId');
    return this.db.$transaction(async (tx) => {
      await booking(tx, id, actor(request));
      const payment = await one(
        tx,
        Prisma.sql`SELECT * FROM payments WHERE id=${paymentId}::uuid AND booking_id=${id}::uuid`,
        'Payment',
      );
      const logs =
        await tx.$queryRaw`SELECT * FROM payment_logs WHERE payment_id=${paymentId}::uuid ORDER BY created_at,id`;
      const allocations =
        await tx.$queryRaw`SELECT * FROM payment_allocations WHERE payment_id=${paymentId}::uuid ORDER BY allocation_type`;
      return { ...payment, simulated: true, logs, allocations };
    });
  }

  @Post('bookings/:id/payments/:paymentId/status')
  @Roles('Tourist', 'Provider', 'Administrator')
  async status(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Param('paymentId') paymentValue: string,
    @Body() body: unknown,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    const paymentId = uuid(paymentValue, 'paymentId');
    const target = input(body).status;
    if (target !== 'Paid' && target !== 'Failed' && target !== 'Refunded')
      throw new BadRequestException('Use Paid, Failed, or Refunded');
    return this.db.$transaction(async (tx) => {
      const current = await booking(tx, id, user);
      const previous = await one<
        Row & { status: string; mode: string; amount: Prisma.Decimal }
      >(
        tx,
        Prisma.sql`
        SELECT p.*,m.name AS mode FROM payments p JOIN payment_modes m ON m.id=p.payment_mode_id
        WHERE p.id=${paymentId}::uuid AND p.booking_id=${id}::uuid FOR UPDATE OF p`,
        'Payment',
      );
      const permitted =
        user.role === 'Administrator' ||
        (previous.mode === 'Direct to Provider' &&
          user.id === current.provider_user_id) ||
        (target !== 'Refunded' &&
          previous.mode === 'Through System' &&
          user.id === current.tourist_id);
      if (!permitted) throw new ForbiddenException();
      if (previous.status === target) return previous;
      const allowed =
        (previous.status === 'Pending' &&
          (target === 'Paid' || target === 'Failed')) ||
        (previous.status === 'Paid' && target === 'Refunded');
      if (!allowed || (target === 'Paid' && current.status !== 'Confirmed')) {
        throw new ConflictException(
          'This payment cannot make that status change',
        );
      }
      if (target === 'Paid') {
        const [{ paid }] = await tx.$queryRaw<
          { paid: Prisma.Decimal }[]
        >`SELECT COALESCE(sum(amount),0) AS paid
          FROM payments WHERE booking_id=${id}::uuid AND status='Paid'`;
        if (paid.plus(previous.amount).greaterThan(current.total_amount))
          throw new ConflictException('Payment exceeds the remaining balance');
        await tx.$executeRaw`WITH snapshot AS (
          SELECT id,rate_percentage,round(${previous.amount}::numeric*rate_percentage/100,2) AS commission
          FROM commission_rates WHERE effective_until IS NULL
        )
        INSERT INTO payment_allocations (payment_id,allocation_type,commission_rate_id,applied_rate_percentage,amount)
        SELECT ${paymentId}::uuid,'Platform Commission',id,rate_percentage,commission FROM snapshot
        UNION ALL
        SELECT ${paymentId}::uuid,'Provider Share',id,100-rate_percentage,${previous.amount}::numeric-commission FROM snapshot`;
      }
      const payment = await one(
        tx,
        Prisma.sql`UPDATE payments SET status=${target},updated_at=now(),
        paid_at=CASE WHEN ${target}='Paid' THEN now() ELSE paid_at END WHERE id=${paymentId}::uuid RETURNING *`,
        'Payment',
      );
      await logPayment(
        tx,
        paymentId,
        user.id,
        previous.status,
        target,
        'Payment status changed',
      );
      const recipient =
        user.id === current.tourist_id
          ? current.provider_user_id
          : current.tourist_id;
      await notify(
        tx,
        recipient,
        'Simulated payment updated',
        `A simulated payment was marked ${target.toLowerCase()}.`,
      );
      return payment;
    });
  }
}
