import { getTableName, is, sql } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import * as schema from '../../src/database/schema';
import { AuthRepository } from '../../src/modules/auth/auth.repository';
import { UserRole } from '../../src/modules/auth/dto/auth.dto';
import { connectTestDatabase, type TestDatabase } from './connect';

const tables = (Object.values(schema) as unknown[]).filter(
  (value): value is PgTable => is(value, PgTable),
);

/** Columnas cuyo CHECK no admite el valor genérico. */
const catalogo = { estado: `'ACTIVO'`, origen: `'PORTAL'` };
const conCheck: Record<string, Record<string, string>> = {
  clientes: catalogo,
  productos: catalogo,
};

describe('paridad Drizzle / pg', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    // Una sola conexión: BEGIN/ROLLBACK cubre query() y orm.
    db = await connectTestDatabase({ DB_POOL_MAX: 1 });
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  it('decodifica igual que pg cada columna de cada tabla', async () => {
    await db.query('BEGIN');
    try {
      await db.query('SET LOCAL session_replication_role = replica');
      for (const [n, table] of tables.entries()) {
        const name = getTableName(table);
        const { rows: columns } = await db.query<{
          c: string;
          ty: string;
          en: string | null;
        }>(
          `SELECT a.attname c, format_type(a.atttypid, a.atttypmod) ty,
             (SELECT enumlabel FROM pg_enum WHERE enumtypid = a.atttypid ORDER BY enumsortorder LIMIT 1) en
           FROM pg_attribute a
           WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped`,
          [name],
        );
        const values = columns.map(({ c, ty, en }) => {
          if (conCheck[name]?.[c]) return conCheck[name][c];
          if (en) return `'${en}'`;
          if (ty === 'uuid')
            return `'22222222-2222-2222-2222-${String(n).padStart(12, '0')}'`;
          if (ty.endsWith('[]')) return `'{a,"b c"}'`;
          if (ty.startsWith('timestamp'))
            return `'2030-01-02 23:59:59.678912+00'`;
          if (ty === 'date') return `'2030-01-02'`;
          if (ty.startsWith('numeric') || /int/.test(ty)) return `'7'`;
          if (ty === 'boolean') return 'true';
          if (/json/.test(ty)) return `'{"a":[1,"x",null]}'`;
          if (ty === 'inet') return `'2001:db8::1/64'`;
          if (ty === 'bytea') return `'\\x00ff10'`;
          // '1' también cumple el CHECK de api_keys.ambiente
          return `'1'`;
        });
        await db.query(
          `INSERT INTO ${name} (${columns.map((c) => c.c).join(',')}) VALUES (${values.join(',')})`,
        );
        const raw = await db.query(`SELECT * FROM ${name} ORDER BY id`);
        const typed = await db.orm.select().from(table).orderBy(sql.raw('id'));
        expect({ name, rows: typed }).toEqual({ name, rows: raw.rows });
      }
    } finally {
      await db.query('ROLLBACK');
    }
  });

  it('no filtra SQL ni parámetros por prepared, execute, relational o savepoint', async () => {
    const values = {
      email: 'superadmin@openapi-sri.com',
      password_hash: 'hash-secreto',
    };
    const attempts: (() => PromiseLike<unknown>)[] = [
      () =>
        db.orm.insert(schema.usuarios).values(values).prepare('dup').execute(),
      () =>
        db.orm.execute(
          sql`INSERT INTO usuarios (email, password_hash) VALUES (${values.email}, ${values.password_hash})`,
        ),
      () =>
        db.orm.query.usuarios.findMany({
          where: sql`1/0 = 1 AND ${values.password_hash} = 'x'`,
        }),
      () =>
        db.orm.transaction((tx) =>
          tx.transaction((sp) => sp.insert(schema.usuarios).values(values)),
        ),
    ];
    for (const attempt of attempts) {
      const error = (await Promise.resolve(attempt()).catch(
        (e: unknown) => e,
      )) as Error;
      expect(error.constructor.name).toBe('DatabaseError');
      expect(error.message).not.toMatch(/Failed query|params:|hash-secreto/);
    }
  });

  it('updateLastLogin no modifica updated_at', async () => {
    const repository = new AuthRepository(db);
    const { id } = await repository.createUser({
      email: 'solo-login@test.com',
      password_hash: 'h',
      rol: UserRole.USER,
      tenant_id: null,
    });
    await repository.updateLastLogin(id);
    const row = await db.queryOne(
      'SELECT updated_at = created_at AS igual FROM usuarios WHERE id = $1',
      [id],
    );
    expect(row).toEqual({ igual: true });
  });
});
