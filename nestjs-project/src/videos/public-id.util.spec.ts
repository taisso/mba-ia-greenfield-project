import { generatePublicId } from './public-id.util';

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
