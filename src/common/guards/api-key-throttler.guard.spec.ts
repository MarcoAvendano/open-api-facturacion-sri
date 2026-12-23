import { ApiKeyThrottlerGuard } from './api-key-throttler.guard';

describe('ApiKeyThrottlerGuard', () => {
  const guard = Object.create(ApiKeyThrottlerGuard.prototype) as {
    getTracker(req: Record<string, unknown>): Promise<string>;
  };

  it('cuenta por key cuando la petición usa una API key', async () => {
    await expect(
      guard.getTracker({ ip: '10.0.0.1', user: { apiKey: { id: 'key-1' } } }),
    ).resolves.toBe('api-key:key-1');
  });

  it.each([[undefined], [{ sub: 'user-1' }]])(
    'sigue contando por IP con JWT o sin usuario (%j)',
    async (user) => {
      await expect(guard.getTracker({ ip: '10.0.0.1', user })).resolves.toBe(
        '10.0.0.1',
      );
    },
  );
});
