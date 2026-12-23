import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { eq, getTableColumns, getTableName, is, sql } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { DatabaseService } from '../../src/database';
import { pgInput } from '../../src/database/column-types';
import * as schema from '../../src/database/schema';
import { DatabaseHealthIndicator } from '../../src/modules/status/database.health';
import { connectTestDatabase, type TestDatabase } from './connect';

const tables = (Object.values(schema) as unknown[]).filter(
  (value): value is PgTable => is(value, PgTable),
);

describe('Drizzle sobre DatabaseService', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await connectTestDatabase();
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  it('el esquema coincide con database/init.sql', async () => {
    const { rows } = await db.query<{ col: string }>(
      `SELECT c.relname || '.' || a.attname || ' ' ||
              format_type(a.atttypid, a.atttypmod) ||
              CASE WHEN a.attnotnull THEN ' not null' ELSE '' END ||
              CASE WHEN a.atthasdef THEN ' default' ELSE '' END AS col
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
         AND a.attnum > 0 AND NOT a.attisdropped`,
    );
    const normalize = (type: string) =>
      type
        .replace('character varying', 'varchar')
        .replace(/,\s+/g, ',')
        .replace(/^public\./, '');

    const declared = tables.flatMap((table) =>
      Object.values(getTableColumns(table)).map(
        (column) =>
          `${getTableName(table)}.${column.name} ${normalize(column.getSQLType())}` +
          (column.notNull ? ' not null' : '') +
          (column.hasDefault ? ' default' : ''),
      ),
    );

    expect(declared.sort()).toEqual(rows.map((r) => normalize(r.col)).sort());
  });

  it('devuelve las filas con los mismos valores y tipos que pg', async () => {
    await db.query(
      `INSERT INTO emisores (ruc, razon_social, direccion_matriz, certificado_p12, certificado_valido_hasta)
       VALUES ('0999999999001', 'Emisor', 'Quito', '\\x0102ff', '2030-01-02 03:04:05.678-05')`,
    );
    await db.query(
      `INSERT INTO webhook_configs (nombre, url, eventos, secreto)
       VALUES ('w', 'http://x', '{a,b}', 's')`,
    );
    await db.query(
      `INSERT INTO auditoria (accion, recurso, ip_address, datos_nuevos)
       VALUES ('A', 'r', '10.0.0.1', '{"n": 1.5}')`,
    );

    let compared = 0;
    for (const table of tables) {
      const name = getTableName(table);
      const raw = await db.query(`SELECT * FROM ${name} ORDER BY id`);
      const typed = await db.orm.select().from(table).orderBy(sql.raw('id'));
      expect({ name, rows: typed }).toEqual({ name, rows: raw.rows });
      compared += raw.rows.length;
    }
    expect(compared).toBeGreaterThan(50);
  });

  it('escribe una columna date sin desplazar el día', async () => {
    const [row] = await db.orm
      .insert(schema.catalogo_retenciones)
      .values({
        tipo: 'T',
        codigo: 'X1',
        descripcion: 'd',
        porcentaje: '1.75',
        vigente_desde: new Date(2025, 11, 31),
      })
      .returning();
    const raw = await db.queryOne<{ dia: string }>(
      'SELECT vigente_desde::text AS dia FROM catalogo_retenciones WHERE id = $1',
      [row.id],
    );
    expect(raw?.dia).toBe('2025-12-31');
    expect(row.porcentaje).toBe('1.75');
  });

  it('pgInput pasa el valor a PostgreSQL como lo haría query()', async () => {
    const probar = async (value: unknown) =>
      db.orm
        .select({ x: sql<unknown>`${pgInput(value as string)}::text` })
        .from(sql`(select 1) t`)
        .then(
          (rows) => rows[0].x,
          (error: { code: string }) => error.code,
        );
    const conQuery = async (value: unknown) =>
      db.query<{ x: unknown }>('SELECT $1::text AS x', [value]).then(
        ({ rows }) => rows[0].x,
        (error: { code: string }) => error.code,
      );

    for (const value of ['a', '', 0, 1.5, null, undefined, [], [1, 2], {}]) {
      expect([value, await probar(value)]).toEqual([
        value,
        await conQuery(value),
      ]);
    }
  });

  it('propaga el error original de pg, sin SQL ni parámetros', async () => {
    const insert = (runner: Pick<DatabaseService['orm'], 'insert'>) =>
      runner.insert(schema.usuarios).values({
        email: 'superadmin@openapi-sri.com',
        password_hash: 'hash-secreto',
      });

    for (const attempt of [
      () => insert(db.orm),
      () => db.orm.transaction((tx) => insert(tx)),
    ]) {
      const error = await Promise.resolve(attempt()).catch((e: unknown) => e);
      expect(error).toMatchObject({
        code: '23505',
        message:
          'duplicate key value violates unique constraint "usuarios_email_key"',
      });
    }
  });

  it('registra las consultas lentas y fallidas sin exponer el SQL', async () => {
    const slow = await connectTestDatabase({ DB_SLOW_QUERY_THRESHOLD_MS: 20 });
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    try {
      await slow.orm.select({ x: sql`pg_sleep(0.05)` }).from(sql`(select 1) t`);
      expect(warn.mock.calls).toEqual([
        [expect.stringMatching(/^\[DB\] ⚠️ Query lento: SELECT → \d+ms$/)],
      ]);

      await expect(
        slow.orm
          .select()
          .from(schema.usuarios)
          .where(eq(schema.usuarios.id, 'valor-privado')),
      ).rejects.toMatchObject({ code: '22P02' });
      expect(error.mock.calls).toEqual([
        [expect.stringMatching(/^\[DB\] ❌ SELECT falló en \d+ms: /)],
      ]);
    } finally {
      warn.mockRestore();
      error.mockRestore();
      await slow.onModuleDestroy();
    }
  });

  it('responde 503 si el pool no fue inicializado', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const down = await connectTestDatabase({ 'database.port': 1 });
    error.mockRestore();
    expect(() => down.orm).toThrow(ServiceUnavailableException);
    await expect(down.transaction(() => Promise.resolve())).rejects.toThrow(
      ServiceUnavailableException,
    );
    await expect(
      new DatabaseHealthIndicator(down).isHealthy('database'),
    ).rejects.toMatchObject({
      causes: { database: { status: 'down' } },
    });
    await expect(
      new DatabaseHealthIndicator(db).isHealthy('database'),
    ).resolves.toEqual({ database: { status: 'up' } });
  });

  it('si la base se pierde después de arrancar, el health responde con el error nativo', async () => {
    const perdida = await connectTestDatabase();
    // El pool existe, pero toda consulta falla
    await perdida.onModuleDestroy();
    await expect(
      new DatabaseHealthIndicator(perdida).isHealthy('database'),
    ).rejects.toMatchObject({
      causes: {
        database: {
          status: 'down',
          message: 'Cannot use a pool after calling end on the pool',
        },
      },
    });
  });
});
