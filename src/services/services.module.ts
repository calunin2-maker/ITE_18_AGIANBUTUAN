import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Module,
  NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AccessGuard, AuthenticatedRequest, Roles } from '../auth/access.guard';
import { AuthModule } from '../auth/auth.module';
import { Database, DatabaseModule } from '../database';
import { serviceInput } from './service-input';

const listing = {
  id: true, name: true, description: true, location: true, price: true,
  isActive: true, createdAt: true, updatedAt: true,
  provider: { select: { id: true, businessName: true } },
  serviceType: { select: { id: true, name: true } },
} satisfies Prisma.ServiceSelect;

function providerId(request: AuthenticatedRequest): string {
  const id = request.user?.provider?.id;
  if (!id) throw new ForbiddenException('Provider profile required');
  return id;
}

function pageOptions(page: unknown) {
  if (page !== undefined && (typeof page !== 'string' || !/^[1-9]\d{0,3}$/.test(page))) {
    throw new BadRequestException('page must be an integer from 1 to 9999');
  }
  return {
    skip: (Number(page ?? 1) - 1) * 25,
    take: 25,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] satisfies Prisma.ServiceOrderByWithRelationInput[],
    select: listing,
  };
}

@Controller('services')
class ServicesController {
  constructor(private readonly db: Database) {}

  @Get('types')
  types() {
    return this.db.serviceType.findMany({ orderBy: { name: 'asc' } });
  }

  @Get()
  browse(@Query('page') page: unknown) {
    return this.db.service.findMany({ where: { isActive: true }, ...pageOptions(page) });
  }

  @Get('mine')
  @Roles('Provider')
  @UseGuards(AccessGuard)
  mine(@Req() request: AuthenticatedRequest, @Query('page') page: unknown) {
    return this.db.service.findMany({ where: { providerId: providerId(request) }, ...pageOptions(page) });
  }

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    const service = await this.db.service.findUnique({ where: { id, isActive: true }, select: listing });
    if (!service) throw new NotFoundException('Service not found');
    return service;
  }

  @Post()
  @Roles('Provider')
  @UseGuards(AccessGuard)
  async create(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    const data = serviceInput(body, false);
    await this.checkType(data.serviceTypeId);
    return this.db.service.create({ data: { ...data, providerId: providerId(request) }, select: listing });
  }

  @Patch(':id')
  @Roles('Provider')
  @UseGuards(AccessGuard)
  async update(@Req() request: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const data = serviceInput(body, true);
    if (data.serviceTypeId) await this.checkType(data.serviceTypeId);
    try {
      return await this.db.service.update({
        where: { id, providerId: providerId(request) }, data, select: listing,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new NotFoundException('Service not found');
      }
      throw error;
    }
  }

  private async checkType(id: string) {
    const type = await this.db.serviceType.findUnique({ where: { id }, select: { id: true } });
    if (!type) throw new BadRequestException('Unknown service type');
  }
}

@Module({ imports: [DatabaseModule, AuthModule], controllers: [ServicesController] })
export class ServicesModule {}
