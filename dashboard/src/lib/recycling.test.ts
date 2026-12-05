import { describe, expect, it } from 'vitest';
import { afterExpiry } from './recycling';

describe('afterExpiry', () => {
  it('says whole days from two days up, hours below', () => {
    expect(afterExpiry(86_400 + 604_800)).toBe('8 days');
    expect(afterExpiry(2 * 86_400)).toBe('2 days');
    expect(afterExpiry(86_400)).toBe('24 hours');
    expect(afterExpiry(3_600)).toBe('1 hour');
    expect(afterExpiry(60)).toBe('1 hour');
  });
});
