import {
  BadRequestException, Body, Controller, Get, Module, NotFoundException, Param,
  ParseUUIDPipe, Post, Query, Req, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AccessGuard, AuthenticatedRequest, Roles } from '../auth/access.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { bookingInput } from './booking-input';

const bookingSelect = {
  id: true, scheduledDate: true, scheduledTime: true, totalAmount: true,
  bookingSource: true, createdAt: true, updatedAt: true,
  tourist: { select: { id: true, firstName: true, lastName: true } },
  status: { select: { name: true } },
  service: {
    select: { id: true, name: true, location: true, provider: { select: { id: true, businessName: true } } },
  },
} satisfies Prisma.BookingSelect;

type BookingRow = Prisma.BookingGetPayload<{ select: typeof bookingSelect }>;

function bookingResponse(row: BookingRow) {
  return {
    ...row,
    scheduledDate: row.scheduledDate.toISOString().slice(0, 10),
    scheduledTime: row.scheduledTime?.toISOString().slice(11, 16) ?? null,
    totalAmount: row.totalAmount.toFixed(2),
    status: row.status.name,
  };
}

function currentUser(request: AuthenticatedRequest) {
  if (!request.user) throw new UnauthorizedException();
  return request.user;
}

function scope(request: AuthenticatedRequest): Prisma.BookingWhereInput {
  const user = currentUser(request);
  if (user.role === 'Tourist') return { touristId: user.id };
  return { service: { provider: { userId: user.id } } };
}

@Controller('bookings')
@UseGuards(AccessGuard)
class BookingsController {
  constructor(private readonly db: Database) {}

  @Post()
  @Roles('Tourist')
  async create(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    const touristId = currentUser(request).id;
    const input = bookingInput(body);
    const booking = await this.db.$transaction(async (tx) => {
      // Hold the listing stable until the booking and agreed price are recorded.
      const [listing] = await tx.$queryRaw<{ price: Prisma.Decimal }[]>`
        SELECT price FROM services
        WHERE id = ${input.serviceId}::uuid AND is_active
        FOR SHARE
      `;
      if (!listing) throw new NotFoundException('Active service not found');
      return tx.booking.create({
        data: {
          scheduledDate: input.scheduledDate, scheduledTime: input.scheduledTime,
          totalAmount: listing.price,
          tourist: { connect: { id: touristId } },
          service: { connect: { id: input.serviceId } },
          status: { connect: { name: 'Pending' } },
        },
        select: bookingSelect,
      });
    });
    return bookingResponse(booking);
  }

  @Get()
  @Roles('Tourist', 'Provider')
  async list(@Req() request: AuthenticatedRequest, @Query('page') page: unknown) {
    if (page !== undefined && (typeof page !== 'string' || !/^[1-9]\d{0,3}$/.test(page))) {
      throw new BadRequestException('page must be an integer from 1 to 9999');
    }
    const rows = await this.db.booking.findMany({
      where: scope(request), select: bookingSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (Number(page ?? 1) - 1) * 25, take: 25,
    });
    return rows.map(bookingResponse);
  }

  @Get(':id')
  @Roles('Tourist', 'Provider')
  async get(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const booking = await this.db.booking.findFirst({ where: { id, ...scope(request) }, select: bookingSelect });
    if (!booking) throw new NotFoundException('Booking not found');
    return bookingResponse(booking);
  }
}

@Module({ imports: [DatabaseModule, AuthModule], controllers: [BookingsController] })
export class BookingsModule {}
