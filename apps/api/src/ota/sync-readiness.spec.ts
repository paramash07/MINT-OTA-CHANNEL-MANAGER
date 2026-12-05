import { computeSyncReadiness, SyncReadinessInput } from './sync-readiness';

const ready: SyncReadinessInput = {
  mappingStatus: 'ACTIVE',
  accountStatus: 'CONNECTED',
  propertyMappingStatus: 'ACTIVE',
  roomMappingStatus: 'ACTIVE',
  roomTypeActive: true,
  ratePlanActive: true,
};

describe('computeSyncReadiness', () => {
  it('is ready only when every condition holds', () => {
    expect(computeSyncReadiness(ready)).toEqual({ ready: true, blockers: [] });
  });

  it.each([
    [{ mappingStatus: 'INACTIVE' }, ['MAPPING_INACTIVE']],
    [{ mappingStatus: 'INVALID' }, ['MAPPING_INVALID']],
    [{ accountStatus: 'DISABLED' }, ['ACCOUNT_NOT_CONNECTED']],
    [{ propertyMappingStatus: undefined }, ['PROPERTY_MAPPING_INACTIVE']],
    [{ propertyMappingStatus: 'INACTIVE' }, ['PROPERTY_MAPPING_INACTIVE']],
    [{ roomMappingStatus: 'INACTIVE' }, ['ROOM_MAPPING_INACTIVE']],
    [{ roomTypeActive: false }, ['ROOM_TYPE_INACTIVE']],
    [{ ratePlanActive: false }, ['RATE_PLAN_INACTIVE']],
  ])('%j -> %j', (patch, blockers) => {
    expect(computeSyncReadiness({ ...ready, ...patch })).toEqual({ ready: false, blockers });
  });

  it('reports blockers in the fixed 8C.3 order', () => {
    expect(
      computeSyncReadiness({
        mappingStatus: 'INACTIVE',
        accountStatus: 'ERROR',
        propertyMappingStatus: null,
        roomMappingStatus: 'INVALID',
        roomTypeActive: false,
        ratePlanActive: false,
      }).blockers,
    ).toEqual([
      'MAPPING_INACTIVE',
      'ACCOUNT_NOT_CONNECTED',
      'PROPERTY_MAPPING_INACTIVE',
      'ROOM_MAPPING_INACTIVE',
      'ROOM_TYPE_INACTIVE',
      'RATE_PLAN_INACTIVE',
    ]);
  });
});
