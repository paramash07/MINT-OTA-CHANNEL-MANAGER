import { z } from 'zod';
import { PropertyType } from './enums';

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const createPropertySchema = z.object({
  name: z.string().trim().min(2).max(120),
  propertyType: z.nativeEnum(PropertyType),
  timezone: z.string().trim().min(3).max(64),
  currency: z.string().trim().length(3).toUpperCase(),
  countryCode: z.string().trim().length(2).toUpperCase(),
  city: z.string().trim().min(2).max(100),
});

export const createRoomTypeSchema = z.object({
  code: z.string().trim().min(2).max(32).toUpperCase(),
  name: z.string().trim().min(2).max(120),
  totalPhysicalRooms: z.number().int().min(1).max(5000),
  baseOccupancy: z.number().int().min(1).max(10).default(2),
  maxAdults: z.number().int().min(1).max(12).default(2),
  maxChildren: z.number().int().min(0).max(10).default(1),
  defaultBaseRate: z.number().nonnegative(),
});

export type PaginationQueryInput = z.infer<typeof paginationQuerySchema>;
export type CreatePropertyInput = z.infer<typeof createPropertySchema>;
export type CreateRoomTypeInput = z.infer<typeof createRoomTypeSchema>;

