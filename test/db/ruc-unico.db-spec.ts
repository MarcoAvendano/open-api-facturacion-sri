import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { connectTestDatabase, type TestDatabase } from './connect';

const id = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
const A = id(1);
const B = id(2);

describe('database/actualizaciones/ruc-unico.sql', () => {
  let db: TestDatabase;
  let deInit: unknown;

  /** Constraints e índices de emisores, tal como los guarda PostgreSQL. */
  const esquema = async () => ({
    constraints: (
      await db.query<Record<string, string>>(
        `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
         WHERE conrelid = 'public.emisores'::regclass ORDER BY conname`,
      )
    ).rows,
    indices: (
      await db.query<Record<string, string>>(
        `SELECT indexname, indexdef FROM pg_indexes
         WHERE schemaname = 'public' AND tablename = 'emisores' ORDER BY indexname`,
      )
    ).rows,
  });
  const filas = async () =>
    (
      await db.query<Record<string, unknown>>(
        'SELECT * FROM emisores ORDER BY id',
      )
    ).rows;

  /** Ejecuta el archivo en una sola llamada y devuelve sus NOTICE. */
  async function actualizar(): Promise<string[]> {
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.pathname = `/${process.env.TEST_DB_NAME}`;
    const client = new Client({ connectionString: url.toString() });
    const avisos: string[] = [];
    client.on('notice', (notice) => avisos.push(notice.message!));
    await client.connect();
    try {
      await client.query(
        readFileSync(
          join(__dirname, '../../database/actualizaciones/ruc-unico.sql'),
          'utf8',
        ),
      );
      return avisos;
    } finally {
      await client.end();
    }
  }

  const sembrar = (values: string) =>
    db.query(
      `INSERT INTO emisores (id, tenant_id, ruc, razon_social, direccion_matriz)
       VALUES ${values}`,
    );

  beforeAll(async () => {
    db = await connectTestDatabase();
    deInit = await esquema();
  });

  beforeEach(async () => {
    await db.query('TRUNCATE tenants, emisores CASCADE');
    await db.query(
      `INSERT INTO tenants (id, nombre) VALUES ('${A}', 'A'), ('${B}', 'B')`,
    );
    // Reconstruye el esquema anterior
    await db.query(
      `ALTER TABLE emisores DROP CONSTRAINT IF EXISTS emisores_ruc_key;
       ALTER TABLE emisores DROP CONSTRAINT IF EXISTS emisores_tenant_id_ruc_key;
       ALTER TABLE emisores ADD CONSTRAINT emisores_tenant_id_ruc_key UNIQUE (tenant_id, ruc);
       CREATE INDEX IF NOT EXISTS idx_emisores_ruc ON public.emisores USING btree (ruc);`,
    );
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  it('con RUC repetidos falla, los lista y no cambia nada', async () => {
    await sembrar(
      `('${id(1)}', '${A}', '1000000000001', 'A', 'Q'),
       ('${id(2)}', '${B}', '1000000000001', 'B', 'Q'),
       ('${id(3)}', NULL, '2000000000001', 'C', 'Q'),
       ('${id(4)}', NULL, '2000000000001', 'D', 'Q'),
       ('${id(5)}', '${A}', '3000000000001', 'E', 'Q')`,
    );
    const antes = { esquema: await esquema(), filas: await filas() };

    await expect(actualizar()).rejects.toMatchObject({
      code: 'P0001',
      message: expect.stringMatching(/1000000000001.*2000000000001/) as string,
    });
    expect({ esquema: await esquema(), filas: await filas() }).toEqual(antes);
  });

  it('deja emisores como init.sql, se puede repetir y avisa los sin tenant', async () => {
    await sembrar(
      `('${id(1)}', '${A}', '1000000000001', 'A', 'Q'),
       ('${id(2)}', NULL, '2000000000001', 'B', 'Q')`,
    );
    const antes = await filas();

    for (let vez = 0; vez < 2; vez++) {
      const avisos = await actualizar();
      expect(avisos.join('\n')).toContain('2000000000001');
      expect(avisos.join('\n')).not.toContain('1000000000001');
      expect(await esquema()).toEqual(deInit);
      expect(await filas()).toEqual(antes);
    }
  });

  it('sin emisores sin tenant no avisa nada', async () => {
    await sembrar(`('${id(1)}', '${A}', '1000000000001', 'A', 'Q')`);
    expect(await actualizar()).toEqual([]);
    expect(await esquema()).toEqual(deInit);
  });

  it('una base ya actualizada también lo admite', async () => {
    await actualizar();
    expect((await actualizar()).join()).not.toContain('sin tenant');
    expect(await esquema()).toEqual(deInit);
  });
});
