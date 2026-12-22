import { Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { Client, Pool, PoolClient } from 'pg';
import { tenants } from '../../src/database/schema';
import type { Orm, OrmTx } from '../../src/database';
import { connectTestDatabase, type TestDatabase } from './connect';

describe('DatabaseService.transaction', () => {
  let db: TestDatabase;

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

  /** La conexión que usa la transacción: el pool la anuncia al entregarla. */
  const transaccion = <T>(
    callback: (client: PoolClient, tx: OrmTx) => Promise<T>,
  ) => {
    let client!: PoolClient;
    const { $client } = db.orm as Orm & { $client: Pool };
    $client.once('acquire', (acquired: PoolClient) => (client = acquired));
    return db.transaction((tx) => callback(client, tx));
  };

  const nombres = async () =>
    (await db.orm.select().from(tenants).orderBy(tenants.nombre)).map(
      (row) => row.nombre,
    );

  it('confirma juntas las escrituras de Drizzle y de pg', async () => {
    const result = await transaccion(async (client, tx) => {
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
    const attempt = db.transaction(async (tx) => {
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
    // pg emite `error` en la conexión: sin listener, Node termina el proceso
    const attempt = transaccion(async (client) => {
      await client.query('SELECT pg_terminate_backend(pg_backend_pid())');
    });

    await expect(attempt).rejects.toMatchObject({ code: '57P01' });
    expect(error).toHaveBeenCalledWith(
      expect.stringMatching(/^\[DB\] ❌ ROLLBACK falló: /),
    );
    expect(await nombres()).toEqual([]);
  });

  it('atiende un corte entre consultas y no deja listeners en la conexión', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    let conexion!: PoolClient;
    const antes = await transaccion((client) => {
      conexion = client;
      return Promise.resolve(client.listenerCount('error'));
    });
    expect(conexion.listenerCount('error')).toBe(antes);

    await transaccion((client) => {
      client.emit('error', new Error('corte'));
      return Promise.resolve();
    });
    expect(error).toHaveBeenCalledWith('[DB] ❌ Conexión perdida: corte');
    expect(await nombres()).toEqual([]);
  });

  it('descarta la conexión si ROLLBACK falla, para no reusar la transacción', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const pid = async () =>
      (await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0].pid;
    const antes = await pid();

    await expect(
      transaccion((client) => {
        jest
          .spyOn(client, 'query')
          .mockRejectedValueOnce(new Error('rollback') as never);
        return Promise.reject(new Error('original'));
      }),
    ).rejects.toThrow('original');

    expect(await pid()).not.toBe(antes);
  });

  it('un COMMIT fallido conserva el error y libera la conexión', async () => {
    await db.query(
      'CREATE TABLE IF NOT EXISTS dif (x int UNIQUE DEFERRABLE INITIALLY DEFERRED)',
    );
    await expect(
      transaccion((client) => client.query('INSERT INTO dif VALUES (1), (1)')),
    ).rejects.toMatchObject({ code: '23505' });
    expect((await db.query('SELECT * FROM dif')).rows).toEqual([]);
  });

  it('transacciones fallidas a la vez no pierden conexiones ni errores', async () => {
    const errores = Array.from({ length: 40 }, (_, i) => new Error(String(i)));
    const results = await Promise.allSettled(
      errores.map((error) =>
        db.transaction(async (tx) => {
          await tx.insert(tenants).values({ nombre: error.message });
          throw error;
        }),
      ),
    );
    results.forEach((result, i) =>
      expect((result as PromiseRejectedResult).reason).toBe(errores[i]),
    );
    expect(await nombres()).toEqual([]);
  });

  it('registra las consultas lentas y fallidas de Drizzle, sin datos', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();

    await db.transaction(async (tx) => {
      await tx.select({ x: sql`pg_sleep(0.05)` }).from(sql`(select 1) t`);
    });
    await expect(
      db.transaction(async (tx) => {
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
