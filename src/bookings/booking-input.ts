import { BadRequestException } from '@nestjs/common';

const dateInButuan = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function bookingInput(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Expected a JSON object');
  }
  const { serviceId, scheduledDate, scheduledTime } = body as Record<string, unknown>;
  if (typeof serviceId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(serviceId)) {
    throw new BadRequestException('serviceId must be a UUID');
  }
  if (typeof scheduledDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate)) {
    throw new BadRequestException('scheduledDate must use YYYY-MM-DD');
  }
  const date = new Date(scheduledDate + 'T00:00:00Z');
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== scheduledDate ||
      scheduledDate < dateInButuan.format(new Date())) {
    throw new BadRequestException('scheduledDate must be a valid date from today onward');
  }
  let time: Date | null = null;
  if (scheduledTime !== undefined && scheduledTime !== null) {
    if (typeof scheduledTime !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(scheduledTime)) {
      throw new BadRequestException('scheduledTime must use HH:mm');
    }
    time = new Date('1970-01-01T' + scheduledTime + ':00Z');
  }
  return { serviceId, scheduledDate: date, scheduledTime: time };
}
