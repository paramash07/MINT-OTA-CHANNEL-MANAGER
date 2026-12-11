import { z } from 'zod';

const identifier = (max: number) => z.string().min(1).max(max)
  .refine((id) => !/\p{Cc}/u.test(id) && id.trim() === id);

export const webhookEventIdentitySchema = z.object({
  externalPropertyId: identifier(150),
  externalEventId: identifier(500).nullable(),
  eventType: z.enum(['NEW', 'MODIFY', 'CANCEL']),
});

export const WEBHOOK_SNAPSHOT_VERSION = 1;
export const WEBHOOK_MAX_ROOM_QUANTITY = 100;
const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((date) => {
    const parsed = new Date(date);
    return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date && !date.startsWith('0000-');
  });
const amount = z.string().regex(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/);

export const webhookRoomSchema = z.object({
  externalRoomId: identifier(150),
  externalRatePlanId: identifier(150).optional(),
  quantity: z.number().int().min(1).max(WEBHOOK_MAX_ROOM_QUANTITY),
  adults: z.number().int().min(1).max(100),
  children: z.number().int().min(0).max(100),
  nightlyAmounts: z.record(localDate, amount),
}).strict();

const envelopeFields = {
  schemaVersion: z.literal(WEBHOOK_SNAPSHOT_VERSION),
  ...webhookEventIdentitySchema.shape,
  externalReservationId: identifier(150),
  ordering: z.object({ scheme: identifier(150), value: identifier(150) }).strict().optional(),
};
const stayFields = {
  checkInDate: localDate,
  checkOutDate: localDate,
  currency: z.string().regex(/^[A-Z]{3}$/),
  totalAmount: amount,
  rooms: z.array(webhookRoomSchema).min(1).max(50),
};

export const normalizedWebhookEventSchema = z.discriminatedUnion('eventType', [
  z.object({ ...envelopeFields, ...stayFields, eventType: z.literal('NEW') }).strict(),
  z.object({ ...envelopeFields, ...stayFields, eventType: z.literal('MODIFY') }).strict(),
  z.object({ ...envelopeFields, eventType: z.literal('CANCEL') }).strict(),
]).superRefine((event, ctx) => {
  if (event.eventType === 'CANCEL') return;
  const start = Date.parse(event.checkInDate);
  const end = Date.parse(event.checkOutDate);
  const nightMs = 86_400_000;
  const count = (end - start) / nightMs;
  if (count < 1 || count > 366) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['checkOutDate'], message: 'Invalid stay length' });
    return;
  }
  const dates = Array.from({ length: count }, (_, index) => new Date(start + index * nightMs).toISOString().slice(0, 10));
  for (const [index, room] of event.rooms.entries()) {
    if (Object.keys(room.nightlyAmounts).length !== count || dates.some((date) => !Object.hasOwn(room.nightlyAmounts, date))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom, path: ['rooms', index, 'nightlyAmounts'], message: 'Expected one amount per stay night',
      });
    }
  }
});

export type NormalizedWebhookEvent = z.infer<typeof normalizedWebhookEventSchema>;
export type WebhookEventIdentity = Pick<NormalizedWebhookEvent, 'externalPropertyId' | 'externalEventId' | 'eventType'>;

/** The authenticated identity is available for deduplication before requiring a new snapshot. */
export interface ParsedWebhookDelivery {
  identity: WebhookEventIdentity;
  normalize(): NormalizedWebhookEvent;
}

/** A signed snapshot whose monetary treatment needs manual review. */
export class WebhookPricingReview extends Error {}
