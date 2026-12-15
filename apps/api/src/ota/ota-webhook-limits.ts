export const OTA_WEBHOOK_MAX_BYTES = 256 * 1024;
export const OTA_WEBHOOK_V1_MAX_SNAPSHOT_BYTES = 256 * 1024;

// Compact V1 JSON can add schemaVersion and a null externalEventId. V2 adds
// its framing and 50 provenance entries with both room and rate mappings.
export const OTA_WEBHOOK_V2_MAX_SNAPSHOT_BYTES = OTA_WEBHOOK_MAX_BYTES + 41 + 84_464;
