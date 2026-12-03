import { BadRequestException } from '@nestjs/common';
import { RatesService } from './rates.service';

describe('RatesService.validateRateBounds', () => {
  const service = new RatesService({} as never, {} as never);

  it('accepts valid positive rate within min/max bounds', () => {
    expect(() => service.validateRateBounds(5500, 3000, 9000)).not.toThrow();
    expect(() => service.validateRateBounds(4000, null, null)).not.toThrow();
  });

  it('rejects non-positive baseRate', () => {
    expect(() => service.validateRateBounds(0, null, null)).toThrow(BadRequestException);
    expect(() => service.validateRateBounds(-100, null, null)).toThrow(BadRequestException);
  });

  it('rejects baseRate outside min/max bounds or inverted min/max', () => {
    expect(() => service.validateRateBounds(2500, 3000, 9000)).toThrow(BadRequestException);
    expect(() => service.validateRateBounds(9500, 3000, 9000)).toThrow(BadRequestException);
    expect(() => service.validateRateBounds(5000, 8000, 4000)).toThrow(BadRequestException);
  });
});

