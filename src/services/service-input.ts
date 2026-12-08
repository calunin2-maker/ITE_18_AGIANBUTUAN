import { BadRequestException } from '@nestjs/common';

function objectBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Expected a JSON object');
  }
  return body as Record<string, unknown>;
}

function text(value: unknown, key: string, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) {
    throw new BadRequestException(`${key} must contain 1 to ${limit} characters`);
  }
  return value.trim();
}

type ServiceInput = {
  name: string;
  description: string;
  location: string;
  price: string;
  serviceTypeId: string;
  isActive?: boolean;
};

export function serviceInput(body: unknown, partial: true): Partial<ServiceInput>;
export function serviceInput(body: unknown, partial: false): ServiceInput;
export function serviceInput(body: unknown, partial: boolean): Partial<ServiceInput> {
  const input = objectBody(body);
  const result: Partial<ServiceInput> = {};
  for (const [key, limit] of [['name', 150], ['description', 5000], ['location', 255]] as const) {
    if (!partial || key in input) result[key] = text(input[key], key, limit);
  }
  if (!partial || 'price' in input) {
    const price = input.price;
    if (typeof price !== 'string' || !/^\d{1,10}(?:\.\d{1,2})?$/.test(price)) {
      throw new BadRequestException('price must be a non-negative decimal string with up to two decimal places');
    }
    result.price = price;
  }
  if (!partial || 'serviceTypeId' in input) {
    const id = input.serviceTypeId;
    if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
      throw new BadRequestException('serviceTypeId must be a UUID');
    }
    result.serviceTypeId = id;
  }
  if ('isActive' in input) {
    if (typeof input.isActive !== 'boolean') throw new BadRequestException('isActive must be a boolean');
    result.isActive = input.isActive;
  }
  if (partial && Object.keys(result).length === 0) {
    throw new BadRequestException('Provide at least one service field to update');
  }
  return result;
}
