import { readFileSync } from 'fs';
import { join } from 'path';
import { ApiKeysRepository } from '../../src/modules/integraciones/api-keys.repository';
import { Ambiente } from '../../src/modules/sri/constants';
import { connectTestDatabase, type TestDatabase } from './connect';

const id = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
const hash = (char: string) => char.repeat(64);

describe('ApiKeysRepository', () => {
  let db: TestDatabase;
  let repository: ApiKeysRepository;

  beforeAll(async () => {
    db = await connectTestDatabase();
    repository = new ApiKeysRepository(db);
  });

  beforeEach(async () => {
    await db.query('TRUNCATE tenants, usuarios CASCADE');
    await db.query(
      `INSERT INTO tenants (id, nombre, estado) VALUES
        ('${id(1)}', 'Uno', 'ACTIVO'), ('${id(2)}', 'Dos', 'ACTIVO'),
        ('${id(3)}', 'Tres', 'SUSPENDIDO')`,
    );
    await db.query(
      `INSERT INTO usuarios (id, email, password_hash, rol, tenant_id, activo) VALUES
        ('${id(1)}', 'admin@uno', 'x', 'ADMIN', '${id(1)}', true),
        ('${id(2)}', 'user@uno', 'x', 'USER', '${id(1)}', true),
        ('${id(3)}', 'inactivo@uno', 'x', 'ADMIN', '${id(1)}', false),
        ('${id(4)}', 'admin@tres', 'x', 'ADMIN', '${id(3)}', true)`,
    );
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  const crear = (changes: Record<string, unknown> = {}) =>
    repository.create({
      tenant_id: id(1),
      nombre: 'ERP',
      ambiente: Ambiente.PRUEBAS,
      key_hash: hash('a'),
      key_hint: 'sk_test_…abcd',
      ...changes,
    });

  it('crea y lista solo las keys del tenant, sin el hash', async () => {
    const creada = await crear({ creado_por: id(1) });
    await crear({ tenant_id: id(2), key_hash: hash('b') });

    expect(creada).toEqual({
      id: expect.any(String) as string,
      nombre: 'ERP',
      ambiente: '1',
      key_hint: 'sk_test_…abcd',
      expira_at: null,
      ultimo_uso_at: null,
      revocada_at: null,
      created_at: expect.any(Date) as Date,
    });
    expect(await repository.findByTenant(id(1))).toEqual([creada]);
  });

  it('solo un ADMIN activo de un tenant activo puede administrar keys', async () => {
    expect(await repository.isActiveAdmin(id(1), id(1))).toBe(true);
    expect(await repository.isActiveAdmin(id(1), id(2))).toBe(false);
    expect(await repository.isActiveAdmin(id(2), id(1))).toBe(false);
    expect(await repository.isActiveAdmin(id(3), id(1))).toBe(false);
    expect(await repository.isActiveAdmin(id(4), id(3))).toBe(false);
  });

  it('encuentra por hash una key vigente', async () => {
    const { id: keyId } = await crear({
      expira_at: new Date(Date.now() + 60_000),
    });
    expect(await repository.findActiveByHash(hash('a'))).toEqual({
      id: keyId,
      tenant_id: id(1),
      ambiente: '1',
    });
    expect(await repository.findActiveByHash(hash('b'))).toBeUndefined();
  });

  it('no encuentra keys vencidas ni de un tenant inactivo', async () => {
    await crear({ expira_at: new Date(Date.now() - 1000) });
    await crear({ tenant_id: id(3), key_hash: hash('b') });
    expect(await repository.findActiveByHash(hash('a'))).toBeUndefined();
    expect(await repository.findActiveByHash(hash('b'))).toBeUndefined();
  });

  it('revoca una sola vez y solo dentro del tenant', async () => {
    const { id: keyId } = await crear();

    expect(await repository.revoke(keyId, id(2))).toBeUndefined();
    expect(await repository.findActiveByHash(hash('a'))).toBeDefined();

    const revocada = await repository.revoke(keyId, id(1));
    expect(revocada!.revocada_at).toBeInstanceOf(Date);
    expect(await repository.findActiveByHash(hash('a'))).toBeUndefined();
    expect(await repository.revoke(keyId, id(1))).toBeUndefined();
    expect(await repository.findByTenant(id(1))).toEqual([revocada]);
  });

  it('registra el último uso como máximo una vez por minuto', async () => {
    const { id: keyId } = await crear();
    const ultimoUso = async () =>
      (await repository.findByTenant(id(1)))[0].ultimo_uso_at;

    await repository.touch(keyId);
    const primero = await ultimoUso();
    expect(primero).toBeInstanceOf(Date);

    await repository.touch(keyId);
    expect(await ultimoUso()).toEqual(primero);

    await db.query(
      `UPDATE api_keys SET ultimo_uso_at = now() - interval '61 seconds'`,
    );
    await repository.touch(keyId);
    expect((await ultimoUso())!.getTime()).toBeGreaterThanOrEqual(
      primero!.getTime(),
    );
  });

  it('rechaza un ambiente desconocido y un hash repetido', async () => {
    await expect(crear({ ambiente: '3' })).rejects.toMatchObject({
      code: '23514',
    });
    await crear();
    await expect(crear()).rejects.toMatchObject({ code: '23505' });
  });

  it('conserva la key si se borra quien la creó y la borra con el tenant', async () => {
    await crear({ creado_por: id(1) });
    await db.query(`DELETE FROM usuarios WHERE id = '${id(1)}'`);
    expect(await db.queryOne('SELECT creado_por FROM api_keys')).toEqual({
      creado_por: null,
    });
    await db.query(`DELETE FROM tenants WHERE id = '${id(1)}'`);
    expect(await db.queryOne('SELECT id FROM api_keys')).toBeNull();
  });

  it('el SQL de actualización crea la misma tabla que init.sql y se puede repetir', async () => {
    const estructura = async () => {
      const { rows } = await db.query<{ item: string }>(
        `SELECT attnum || attname || format_type(atttypid, atttypmod) || attnotnull ||
                coalesce(pg_get_expr(adbin, adrelid), '') AS item
           FROM pg_attribute LEFT JOIN pg_attrdef ON adrelid = attrelid AND adnum = attnum
          WHERE attrelid = 'public.api_keys'::regclass AND attnum > 0
         UNION ALL
         SELECT conname || pg_get_constraintdef(oid) FROM pg_constraint
          WHERE conrelid = 'public.api_keys'::regclass
         UNION ALL
         SELECT indexdef FROM pg_indexes WHERE tablename = 'api_keys'
         ORDER BY 1`,
      );
      return rows.map((row) => row.item);
    };
    const esperada = await estructura();
    const upgrade = readFileSync(
      join(__dirname, '../../database/actualizaciones/api-keys.sql'),
      'utf8',
    );

    await db.query('DROP TABLE api_keys');
    await db.query(upgrade);
    await db.query(upgrade);

    expect(await estructura()).toEqual(esperada);
  });
});
