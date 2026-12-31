import { generatePublicId, isPublicId } from './public-id.util';

describe('generatePublicId', () => {
  it('should produce 11 URL-safe characters', () => {
    for (let i = 0; i < 100; i++) {
      expect(generatePublicId()).toMatch(/^[A-Za-z0-9_-]{11}$/);
    }
  });

  it('should not repeat across many calls', () => {
    const ids = Array.from({ length: 10_000 }, generatePublicId);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('isPublicId', () => {
  it('should accept generated ids', () => {
    expect(isPublicId(generatePublicId())).toBe(true);
  });

  it.each(['', 'short', 'far-too-long-id', 'abc\u0000efghij', 'abcdefghij\n'])(
    'should reject %j',
    (value) => {
      expect(isPublicId(value)).toBe(false);
    },
  );
});
