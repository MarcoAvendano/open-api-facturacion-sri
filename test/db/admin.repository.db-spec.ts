import { AdminRepository } from '../../src/modules/admin/admin.repository';
import { connectTestDatabase, type TestDatabase } from './connect';

const T = '00000000-0000-4000-8000-000000000001';

describe('AdminRepository', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await connectTestDatabase();
    await db.query('TRUNCATE tenants, usuarios, invitaciones CASCADE');
  });
  afterAll(() => db.onModuleDestroy());

  it('cuenta cero en una base vacía y después cada estado', async () => {
    const repository = new AdminRepository(db);
    expect(await repository.count()).toEqual({
      tenants: { total: 0, activos: 0, suspendidos: 0, inactivos: 0 },
      usuarios: { total: 0, activos: 0 },
      invitaciones: { pendientes: 0, vencidas: 0 },
      apiKeys: { vigentes: 0 },
    });

    await db.query(
      `INSERT INTO tenants (id, nombre, estado) VALUES
        ('${T}', 'A', 'ACTIVO'), (gen_random_uuid(), 'B', 'ACTIVO'),
        (gen_random_uuid(), 'C', 'SUSPENDIDO'), (gen_random_uuid(), 'D', 'INACTIVO')`,
    );
    await db.query(
      `INSERT INTO usuarios (email, password_hash, activo) VALUES
        ('a@x', 'h', true), ('b@x', 'h', true), ('c@x', 'h', false)`,
    );
    await db.query(
      `INSERT INTO invitaciones (email, rol, token_hash, expira_at, aceptada_at, anulada_at) VALUES
        ('d@x', 'SUPERADMIN', '1', now() + interval '1 hour', NULL, NULL),
        ('e@x', 'SUPERADMIN', '2', now() - interval '1 hour', NULL, NULL),
        ('f@x', 'SUPERADMIN', '3', now() + interval '1 hour', now(), NULL),
        ('g@x', 'SUPERADMIN', '4', now() + interval '1 hour', NULL, now())`,
    );
    await db.query(
      `INSERT INTO api_keys (tenant_id, nombre, ambiente, key_hash, key_hint, expira_at, revocada_at) VALUES
        ('${T}', 'a', '1', '1', 'x', NULL, NULL),
        ('${T}', 'b', '1', '2', 'x', now() - interval '1 hour', NULL),
        ('${T}', 'c', '1', '3', 'x', NULL, now())`,
    );
    expect(await repository.count()).toEqual({
      tenants: { total: 4, activos: 2, suspendidos: 1, inactivos: 1 },
      usuarios: { total: 3, activos: 2 },
      invitaciones: { pendientes: 1, vencidas: 1 },
      apiKeys: { vigentes: 1 },
    });
  });
});
