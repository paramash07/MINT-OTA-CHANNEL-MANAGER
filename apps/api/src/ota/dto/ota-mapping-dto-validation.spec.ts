import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateOtaChannelAccountDto, UpdateOtaChannelAccountDto } from './ota-accounts.dto';
import { UpsertOtaPropertyMappingDto } from './ota-property-mappings.dto';
import { UpsertOtaRatePlanMappingDto } from './ota-rate-plan-mappings.dto';
import { UpsertOtaRoomMappingDto } from './ota-room-mappings.dto';

type DtoCase = {
  dto: new () => object;
  idField?: string;
  nameField: string;
  base: Record<string, unknown>;
};

const cases: DtoCase[] = [
  {
    dto: UpsertOtaPropertyMappingDto,
    idField: 'externalPropertyId',
    nameField: 'externalPropertyName',
    base: { externalPropertyId: 'ext-1' },
  },
  {
    dto: CreateOtaChannelAccountDto,
    idField: 'externalPropertyId',
    nameField: 'externalPropertyName',
    base: { providerCode: 'BOOKING_COM', externalPropertyId: 'ext-1' },
  },
  {
    dto: UpdateOtaChannelAccountDto,
    idField: 'externalPropertyId',
    nameField: 'externalPropertyName',
    base: {},
  },
  {
    dto: UpsertOtaRoomMappingDto,
    idField: 'externalRoomId',
    nameField: 'externalRoomName',
    base: { externalRoomId: 'room-1' },
  },
  {
    dto: UpsertOtaRatePlanMappingDto,
    idField: 'externalRatePlanId',
    nameField: 'externalRatePlanName',
    base: { externalRatePlanId: 'rate-1' },
  },
];

async function failingProperties(dto: new () => object, body: Record<string, unknown>) {
  const errors = await validate(plainToInstance(dto, body));
  return errors.map((error) => error.property);
}

const CONTROL_CHARACTER_NAMES = [
  'bad\u0000name', // NUL: rejected by PostgreSQL text columns
  'bad\u0007name', // BEL
  'line\nbreak',
  'tab\tname',
  'del\u007fname',
  'c1\u0085name', // NEL (C1 control)
];

const ORDINARY_UNICODE_NAMES = [
  'Deluxe King – Ocean View',
  'Suite Ä Café Ñandú',
  '豪华海景房',
  'Номер люкс',
  'غرفة ديلوكس',
  'Garden Villa 🌴',
  '',
  '   ',
];

describe.each(cases)('$dto.name external field validation', ({ dto, idField, nameField, base }) => {
  it.each(CONTROL_CHARACTER_NAMES)(`rejects control characters in ${nameField}: %j`, async (name) => {
    expect(await failingProperties(dto, { ...base, [nameField]: name })).toEqual([nameField]);
  });

  it.each(ORDINARY_UNICODE_NAMES)(`accepts ordinary Unicode in ${nameField}: %j`, async (name) => {
    expect(await failingProperties(dto, { ...base, [nameField]: name })).toEqual([]);
  });

  it(`keeps the existing ${idField} rules`, async () => {
    for (const badId of ['', '   ', 'bad\u0000id', 'bad\u0007id', 'x'.repeat(151)]) {
      expect(await failingProperties(dto, { ...base, [idField!]: badId })).toEqual([idField]);
    }
    for (const goodId of ['12345', 'RATE-ÄÖ-1', 'room 7']) {
      expect(await failingProperties(dto, { ...base, [idField!]: goodId })).toEqual([]);
    }
  });
});
