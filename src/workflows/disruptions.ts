import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, stat, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AccessGuard, AuthenticatedRequest, Roles } from '../auth/access.guard';
import { Database } from '../database';
import {
  actor,
  booking,
  calendarDate,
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

const reportRoles = ['Tourist', 'Provider', 'Administrator'] as const;
type Evidence = { originalname: string; mimetype: string; buffer: Buffer };

function supportedEvidence(file: Evidence) {
  const bytes = file.buffer;
  switch (file.mimetype) {
    case 'image/jpeg':
      return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    case 'image/png':
      return bytes
        .subarray(0, 8)
        .equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    case 'image/webp':
      return (
        bytes.toString('ascii', 0, 4) === 'RIFF' &&
        bytes.toString('ascii', 8, 12) === 'WEBP'
      );
    case 'video/mp4':
      return bytes.toString('ascii', 4, 8) === 'ftyp';
    case 'application/pdf':
      return bytes.toString('ascii', 0, 5) === '%PDF-';
    default:
      return false;
  }
}

function coordinate(value: unknown, limit: number): number | null {
  if (value == null) return null;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    Math.abs(value) > limit
  ) {
    throw new BadRequestException('Invalid coordinate');
  }
  return value;
}

function timestamp(value: unknown, field: string): string | null {
  if (value == null) return null;
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) ||
    !Number.isFinite(Date.parse(value))
  ) {
    throw new BadRequestException(
      `${field} must be an ISO timestamp with a timezone`,
    );
  }
  calendarDate(value.slice(0, 10), field);
  return value;
}

@Controller()
@UseGuards(AccessGuard)
export class DisruptionsController {
  constructor(private readonly db: Database) {}

  @Get('disruption-types')
  @Roles(...reportRoles)
  types() {
    return this.db.$queryRaw`SELECT * FROM disruption_types ORDER BY name`;
  }

  @Get('disruptions')
  @Roles(...reportRoles)
  reports(@Req() request: AuthenticatedRequest) {
    const user = actor(request);
    return this.db.$queryRaw`SELECT * FROM disruptions
      WHERE status IN ('Verified','Resolved') OR reported_by_user_id=${user.id}::uuid
        OR ${user.role === 'Administrator'}
      ORDER BY created_at DESC, id LIMIT 100`;
  }

  @Post('disruptions')
  @Roles(...reportRoles)
  async report(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    const user = actor(request);
    const data = input(body);
    const type = uuid(data.disruptionTypeId, 'disruptionTypeId');
    const title = text(data.title, 'title', 150);
    const road = text(data.roadName, 'roadName', 150);
    const location = text(
      data.locationDescription,
      'locationDescription',
      3000,
    );
    const description = optionalText(data.description, 'description', 3000);
    const latitude = coordinate(data.latitude, 90);
    const longitude = coordinate(data.longitude, 180);
    const start = timestamp(data.startedAt, 'startedAt');
    const end = timestamp(data.expectedEndAt, 'expectedEndAt');
    if (start && end && Date.parse(start) >= Date.parse(end))
      throw new BadRequestException('expectedEndAt must follow startedAt');
    return this.db.$transaction(async (tx) => {
      const report = await one(
        tx,
        Prisma.sql`
        INSERT INTO disruptions
          (disruption_type_id,reported_by_user_id,title,road_name,location_description,latitude,longitude,started_at,expected_end_at)
        SELECT id,${user.id}::uuid,${title},${road},${location},${latitude},${longitude},${start}::timestamptz,${end}::timestamptz
        FROM disruption_types WHERE id=${type}::uuid RETURNING *`,
        'Disruption type',
      );
      if (description) {
        await tx.$executeRaw`INSERT INTO disruption_descriptions (disruption_id,created_by_user_id,category,description)
          VALUES (${report.id}::uuid,${user.id}::uuid,'Incident Description',${description})`;
      }
      await tx.$executeRaw`INSERT INTO disruption_updates (disruption_id,updated_by_user_id,new_status)
        VALUES (${report.id}::uuid,${user.id}::uuid,'Pending Verification')`;
      await tx.$executeRaw`INSERT INTO notifications (recipient_user_id,title,message)
        SELECT u.id,'New road disruption report','A disruption is awaiting review.'
        FROM users u JOIN roles r ON r.id=u.role_id WHERE r.name='Administrator' AND u.is_active`;
      return report;
    });
  }

  @Get('disruptions/:id')
  @Roles(...reportRoles)
  async details(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    const report = await this.readReport(
      id,
      user.id,
      user.role === 'Administrator',
    );
    const [descriptions, updates, media] = await Promise.all([
      this.db
        .$queryRaw`SELECT * FROM disruption_descriptions WHERE disruption_id=${id}::uuid ORDER BY created_at,id`,
      this.db
        .$queryRaw`SELECT * FROM disruption_updates WHERE disruption_id=${id}::uuid ORDER BY created_at,id`,
      this.db
        .$queryRaw`SELECT id,original_filename,mime_type,created_at FROM disruption_media
        WHERE disruption_id=${id}::uuid ORDER BY created_at,id`,
    ]);
    return { ...report, descriptions, updates, media };
  }

  @Post('disruptions/:id/descriptions')
  @Roles(...reportRoles)
  async describe(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Body() body: unknown,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    const data = input(body);
    if (
      data.category !== 'Incident Description' &&
      data.category !== 'Road Condition' &&
      data.category !== 'Tourist Impact' &&
      data.category !== 'Resolution Details'
    ) {
      throw new BadRequestException('Invalid description category');
    }
    const description = text(data.description, 'description', 3000);
    return one(
      this.db,
      Prisma.sql`
      INSERT INTO disruption_descriptions (disruption_id,created_by_user_id,category,description)
      SELECT id,${user.id}::uuid,${data.category},${description} FROM disruptions
      WHERE id=${id}::uuid AND (reported_by_user_id=${user.id}::uuid OR ${user.role === 'Administrator'})
      RETURNING *`,
      'Disruption',
    );
  }

  @Post('disruptions/:id/review')
  @Roles('Administrator')
  async review(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Body() body: unknown,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    const data = input(body);
    const target = data.status;
    if (
      target !== 'Verified' &&
      target !== 'Rejected' &&
      target !== 'Resolved'
    ) {
      throw new BadRequestException('Use Verified, Rejected, or Resolved');
    }
    const remarks = optionalText(data.remarks, 'remarks', 3000);
    return this.db.$transaction(async (tx) => {
      const report = await one<
        Row & { status: string; reported_by_user_id: string }
      >(
        tx,
        Prisma.sql`
        SELECT * FROM disruptions WHERE id=${id}::uuid FOR UPDATE`,
        'Disruption',
      );
      const allowed =
        (report.status === 'Pending Verification' &&
          (target === 'Verified' || target === 'Rejected')) ||
        (report.status === 'Verified' && target === 'Resolved');
      if (!allowed)
        throw new ConflictException(
          'This disruption cannot make that status change',
        );
      const result = await one(
        tx,
        Prisma.sql`UPDATE disruptions SET status=${target},reviewed_by_user_id=${user.id}::uuid,
        verified_at=CASE WHEN ${target}='Verified' THEN now() ELSE verified_at END,updated_at=now()
        WHERE id=${id}::uuid RETURNING *`,
        'Disruption',
      );
      await tx.$executeRaw`INSERT INTO disruption_updates
        (disruption_id,updated_by_user_id,previous_status,new_status,update_description)
        VALUES (${id}::uuid,${user.id}::uuid,${report.status},${target},${remarks})`;
      await notify(
        tx,
        report.reported_by_user_id,
        'Disruption status changed',
        `Your report is now ${target.toLowerCase()}.`,
      );
      return result;
    });
  }

  @Post('disruptions/:id/affected-bookings')
  @Roles('Provider', 'Administrator')
  async identify(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Body() body: unknown,
  ) {
    const user = actor(request);
    const disruptionId = uuid(value, 'id');
    const data = input(body);
    const bookingId = uuid(data.bookingId, 'bookingId');
    const remarks = text(data.remarks, 'remarks', 3000);
    return this.db.$transaction(async (tx) => {
      const current = await booking(tx, bookingId, user);
      providerOrAdmin(user, current.provider_user_id);
      if (current.status !== 'Pending' && current.status !== 'Confirmed')
        throw new ConflictException('Booking is closed');
      const report = await one<Row & { status: string; in_window: boolean }>(
        tx,
        Prisma.sql`
        SELECT id,status,
          (started_at IS NULL OR ${current.scheduled_date}::date >= (started_at AT TIME ZONE 'Asia/Manila')::date)
          AND (expected_end_at IS NULL OR ${current.scheduled_date}::date <= (expected_end_at AT TIME ZONE 'Asia/Manila')::date)
          AS in_window FROM disruptions WHERE id=${disruptionId}::uuid FOR SHARE`,
        'Disruption',
      );
      if (report.status !== 'Verified' || !report.in_window)
        throw new ConflictException(
          'A verified disruption covering the booking date is required',
        );
      const result = await inserted(
        tx,
        Prisma.sql`
        INSERT INTO affected_bookings (disruption_id,booking_id,identified_by_user_id,remarks)
        VALUES (${disruptionId}::uuid,${bookingId}::uuid,${user.id}::uuid,${remarks})
        ON CONFLICT DO NOTHING RETURNING *`,
        'This booking is already linked to the disruption',
      );
      await notify(
        tx,
        current.tourist_id,
        'Booking affected',
        'A verified road disruption may affect your booking.',
      );
      return result;
    });
  }

  @Get('affected-bookings')
  @Roles(...reportRoles)
  affected(@Req() request: AuthenticatedRequest) {
    const user = actor(request);
    return this.db
      .$queryRaw`SELECT a.*,d.title AS disruption_title,b.scheduled_date
      FROM affected_bookings a JOIN disruptions d ON d.id=a.disruption_id
      JOIN bookings b ON b.id=a.booking_id JOIN services s ON s.id=b.service_id JOIN providers p ON p.id=s.provider_id
      WHERE b.tourist_id=${user.id}::uuid OR p.user_id=${user.id}::uuid OR ${user.role === 'Administrator'}
      ORDER BY a.identified_at DESC,a.id LIMIT 100`;
  }

  @Post('services/:id/availability-blocks')
  @Roles('Provider', 'Administrator')
  async block(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Body() body: unknown,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    const data = input(body);
    const starts = calendarDate(data.startsOn, 'startsOn');
    const ends = calendarDate(data.endsOn, 'endsOn');
    if (starts > ends)
      throw new BadRequestException('endsOn must be on or after startsOn');
    const reason = text(data.reason, 'reason', 3000);
    const disruption =
      data.disruptionId == null
        ? null
        : uuid(data.disruptionId, 'disruptionId');
    return this.db.$transaction(async (tx) => {
      const listing = await one<Row & { user_id: string }>(
        tx,
        Prisma.sql`
        SELECT s.id,p.user_id FROM services s JOIN providers p ON p.id=s.provider_id
        WHERE s.id=${id}::uuid FOR UPDATE OF s`,
        'Service',
      );
      providerOrAdmin(user, listing.user_id);
      if (disruption)
        await one(
          tx,
          Prisma.sql`SELECT id FROM disruptions WHERE id=${disruption}::uuid AND status='Verified'`,
          'Verified disruption',
        );
      const result = await one(
        tx,
        Prisma.sql`
        INSERT INTO service_availability_blocks (service_id,disruption_id,created_by_user_id,starts_on,ends_on,reason)
        VALUES (${id}::uuid,${disruption}::uuid,${user.id}::uuid,${starts}::date,${ends}::date,${reason}) RETURNING *`,
        'Availability block',
      );
      await tx.$executeRaw`INSERT INTO notifications (recipient_user_id,title,message)
        SELECT DISTINCT b.tourist_id,'Service availability changed','A service on one of your bookings has a new availability block.'
        FROM bookings b JOIN booking_statuses bs ON bs.id=b.booking_status_id
        WHERE b.service_id=${id}::uuid AND b.scheduled_date BETWEEN ${starts}::date AND ${ends}::date
        AND bs.name IN ('Pending','Confirmed')`;
      return result;
    });
  }

  @Get('services/:id/availability-blocks')
  @Roles(...reportRoles)
  availability(@Param('id') value: string) {
    const id = uuid(value, 'id');
    return this.db
      .$queryRaw`SELECT id,starts_on,ends_on FROM service_availability_blocks
      WHERE service_id=${id}::uuid AND ended_at IS NULL ORDER BY starts_on,id LIMIT 100`;
  }

  @Post('availability-blocks/:id/end')
  @Roles('Provider', 'Administrator')
  end(@Req() request: AuthenticatedRequest, @Param('id') value: string) {
    const user = actor(request);
    const id = uuid(value, 'id');
    return one(
      this.db,
      Prisma.sql`UPDATE service_availability_blocks a SET ended_at=COALESCE(a.ended_at,now())
      FROM services s JOIN providers p ON p.id=s.provider_id WHERE a.id=${id}::uuid AND a.service_id=s.id
      AND (p.user_id=${user.id}::uuid OR ${user.role === 'Administrator'}) RETURNING a.*`,
      'Availability block',
    );
  }

  @Post('disruptions/:id/media')
  @Roles(...reportRoles)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 },
    }),
  )
  async upload(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @UploadedFile() file?: Evidence,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    if (!file?.buffer.length || !supportedEvidence(file)) {
      throw new BadRequestException(
        'Upload a JPEG, PNG, WebP, MP4, or PDF file up to 5 MiB',
      );
    }
    await one(
      this.db,
      Prisma.sql`SELECT id FROM disruptions WHERE id=${id}::uuid AND
      (reported_by_user_id=${user.id}::uuid OR ${user.role === 'Administrator'})`,
      'Disruption',
    );
    const fileId = randomUUID();
    const folder = resolve(process.env.EVIDENCE_DIRECTORY || 'data/evidence');
    const path = resolve(folder, fileId);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writeFile(path, file.buffer, { flag: 'wx', mode: 0o600 });
    try {
      return await one(
        this.db,
        Prisma.sql`INSERT INTO disruption_media (id,disruption_id,uploaded_by_user_id,original_filename,mime_type)
        VALUES (${fileId}::uuid,${id}::uuid,${user.id}::uuid,${file.originalname.slice(0, 255)},${file.mimetype})
        RETURNING *`,
        'Disruption media',
      );
    } catch (error) {
      await unlink(path).catch(() => undefined);
      throw error;
    }
  }

  @Get('disruptions/:id/media/:fileId')
  @Roles(...reportRoles)
  async download(
    @Req() request: AuthenticatedRequest,
    @Param('id') value: string,
    @Param('fileId') fileValue: string,
  ) {
    const user = actor(request);
    const id = uuid(value, 'id');
    const fileId = uuid(fileValue, 'fileId');
    await this.readReport(id, user.id, user.role === 'Administrator');
    await one(
      this.db,
      Prisma.sql`SELECT id FROM disruption_media WHERE id=${fileId}::uuid AND disruption_id=${id}::uuid`,
      'Disruption media',
    );
    const path = resolve(
      process.env.EVIDENCE_DIRECTORY || 'data/evidence',
      fileId,
    );
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw new NotFoundException('Evidence file not found');
    return new StreamableFile(createReadStream(path), {
      type: 'application/octet-stream',
      disposition: `attachment; filename="${fileId}"`,
      length: info.size,
    });
  }

  private readReport(id: string, userId: string, administrator: boolean) {
    return one(
      this.db,
      Prisma.sql`SELECT * FROM disruptions WHERE id=${id}::uuid AND
      (status IN ('Verified','Resolved') OR reported_by_user_id=${userId}::uuid OR ${administrator})`,
      'Disruption',
    );
  }
}
