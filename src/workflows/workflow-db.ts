import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuthenticatedRequest } from '../auth/access.guard';

export type Tx = Prisma.TransactionClient;
export type Actor = NonNullable<AuthenticatedRequest['user']>;
export type Row = Record<string, unknown> & { id: string };

export function actor(request: AuthenticatedRequest): Actor {
  if (!request.user) throw new UnauthorizedException();
  return request.user;
}

export function input(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Expected a JSON object');
  }
  return body as Record<string, unknown>;
}

export function text(value: unknown, field: string, length: number): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > length
  ) {
    throw new BadRequestException(
      `${field} must contain 1 to ${length} characters`,
    );
  }
  return value.trim();
}

export function optionalText(
  value: unknown,
  field: string,
  length: number,
): string | null {
  return value == null ? null : text(value, field, length);
}

export function uuid(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
  ) {
    throw new BadRequestException(`${field} must be a UUID`);
  }
  return value.toLowerCase();
}

export function decimal(value: unknown, field: string): Prisma.Decimal {
  if (typeof value !== 'string' || !/^\d{1,10}(?:\.\d{1,2})?$/.test(value)) {
    throw new BadRequestException(
      `${field} must be a non-negative decimal string`,
    );
  }
  return new Prisma.Decimal(value);
}

export function calendarDate(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value.startsWith('0000-')
  ) {
    throw new BadRequestException(`${field} must use YYYY-MM-DD`);
  }
  const date = new Date(value + 'T00:00:00Z');
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new BadRequestException(`${field} must be a valid date`);
  }
  return value;
}

export function clock(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new BadRequestException('Time must use HH:mm');
  }
  return value;
}

export async function one<T extends Row>(
  db: Tx,
  query: Prisma.Sql,
  label: string,
): Promise<T> {
  const [row] = await db.$queryRaw<T[]>(query);
  if (!row) throw new NotFoundException(`${label} not found`);
  return row;
}

export async function inserted(
  db: Tx,
  query: Prisma.Sql,
  message: string,
): Promise<Row> {
  const [row] = await db.$queryRaw<Row[]>(query);
  if (!row) throw new ConflictException(message);
  return row;
}

type Booking = Row & {
  tourist_id: string;
  provider_user_id: string;
  service_id: string;
  scheduled_date: Date;
  scheduled_time: Date | null;
  total_amount: Prisma.Decimal;
  status: string;
};

export async function booking(
  db: Tx,
  id: string,
  user: Actor,
): Promise<Booking> {
  const result = await one<Booking>(
    db,
    Prisma.sql`
    SELECT b.*, bs.name AS status, p.user_id AS provider_user_id
    FROM bookings b JOIN booking_statuses bs ON bs.id=b.booking_status_id
    JOIN services s ON s.id=b.service_id JOIN providers p ON p.id=s.provider_id
    WHERE b.id=${id}::uuid FOR UPDATE OF b`,
    'Booking',
  );
  if (
    user.role !== 'Administrator' &&
    result.tourist_id !== user.id &&
    result.provider_user_id !== user.id
  ) {
    throw new NotFoundException('Booking not found');
  }
  return result;
}

export function providerOrAdmin(user: Actor, providerUserId: string) {
  if (user.role !== 'Administrator' && user.id !== providerUserId)
    throw new ForbiddenException();
}

export async function notify(
  db: Tx,
  recipient: string,
  title: string,
  message: string,
) {
  await db.$executeRaw`INSERT INTO notifications (recipient_user_id,title,message)
    VALUES (${recipient}::uuid,${title},${message})`;
}
