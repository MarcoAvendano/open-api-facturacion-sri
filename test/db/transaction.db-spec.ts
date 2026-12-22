import { Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { Client, PoolClient } from 'pg';
import { DatabaseService } from '../../src/database';
import { tenants } from '../../src/database/schema';
import { connectTestDatabase } from './connect';

describe('DatabaseService.transaction', () => {
  let db: DatabaseService;

  beforeEach(async () => {
    // Una sola conexión: si alguna no vuelve al pool, la siguiente falla.
    db = await connectTestDatabase({
      DB_POOL_MAX: 1,
      DB_CONNECTION_TIMEOUT: 500,
      DB_SLOW_QUERY_THRESHOLD_MS: 20,
    });
    await db.query('TRUNCATE tenants CASCADE');
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await db.onModuleDestroy();
  });

  const nombres = async () =>
    (await db.orm.select().from(tenants).orderBy(tenants.nombre)).map(
      (row) => row.nombre,
    );

  it('confirma juntas las escrituras de Drizzle y de pg', async () => {
    const result = await db.transaction(async (client, tx) => {
      await tx.insert(tenants).values({ nombre: 'drizzle' });
      const { rows } = await client.query<{ nombre: string }>(
        'SELECT nombre FROM tenants',
      );
      expect(rows).toEqual([{ nombre: 'drizzle' }]);
      await client.query(`INSERT INTO tenants (nombre) VALUES ('pg')`);
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(await nombres()).toEqual(['drizzle', 'pg']);
  });

  it('deshace todo ante un error, que llega sin envolver', async () => {
    const attempt = db.transaction(async (_client, tx) => {
      await tx.insert(tenants).values({ nombre: 'a' });
      await tx.insert(tenants).values({ nombre: 'x'.repeat(301) });
    });

    await expect(attempt).rejects.toMatchObject({
      code: '22001',
      message: 'value too long for type character varying(300)',
    });
    expect(await nombres()).toEqual([]);
  });

  it('devuelve la conexión al pool si falla BEGIN', async () => {
    const falla = jest
      .spyOn(Client.prototype, 'query')
      .mockRejectedValueOnce(new Error('sin red') as never);

    await expect(db.transaction(() => Promise.resolve())).rejects.toThrow(
      'sin red',
    );
    falla.mockRestore();
    expect(await nombres()).toEqual([]);
  });

  it('si se corta la conexión informa el error original y el pool se recupera', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const attempt = db.transaction(async (client: PoolClient) => {
      client.on('error', () => undefined);
      await client.query('SELECT pg_terminate_backend(pg_backend_pid())');
    });

    await expect(attempt).rejects.toMatchObject({ code: '57P01' });
    expect(error).toHaveBeenCalledWith(
      expect.stringMatching(/^\[DB\] ❌ ROLLBACK falló: /),
    );
    expect(await nombres()).toEqual([]);
  });

  it('registra las consultas lentas y fallidas de Drizzle, sin datos', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await db.transaction(async (_client, tx) => {
      await tx.select({ x: sql`pg_sleep(0.05)` }).from(sql`(select 1) t`);
    });
    await expect(
      db.transaction(async (_client, tx) => {
        await tx.select().from(tenants).where(eq(tenants.id, 'no-uuid'));
      }),
    ).rejects.toMatchObject({ code: '22P02' });

    expect(warn.mock.calls).toEqual([
      [expect.stringMatching(/^\[DB\] ⚠️ Query lento: SELECT → \d+ms$/)],
    ]);
    expect(error.mock.calls).toEqual([
      [expect.stringMatching(/^\[DB\] ❌ SELECT falló en \d+ms: /)],
    ]);
  });
});
