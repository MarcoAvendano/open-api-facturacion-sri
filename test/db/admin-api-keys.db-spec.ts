import { AdminApiKeysService } from '../../src/modules/integraciones/admin-api-keys.service';
import { ApiKeysRepository } from '../../src/modules/integraciones/api-keys.repository';
import { EstadoApiKey } from '../../src/modules/integraciones/dto';
import { Ambiente } from '../../src/modules/sri/constants';
import { connectTestDatabase, type TestDatabase } from './connect';

const uid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [ACME, BETA] = [uid(1), uid(2)];
const hash = (char: string) => char.repeat(64);

describe('API keys para SUPERADMIN', () => {
  let db: TestDatabase;
  let repository: ApiKeysRepository;
  let service: AdminApiKeysService;

  beforeAll(async () => {
    db = await connectTestDatabase();
    repository = new ApiKeysRepository(db);
    service = new AdminApiKeysService(repository);
  });
  afterAll(() => db.onModuleDestroy());

  beforeEach(async () => {
    await db.query('TRUNCATE tenants, usuarios CASCADE');
    await db.query(
      `INSERT INTO tenants (id, nombre) VALUES ('${ACME}', 'Acme'), ('${BETA}', 'Beta_1')`,
    );
    // Las dos primeras comparten fecha: el orden y el cursor usan también el id
    await db.query(
      `INSERT INTO api_keys (id, tenant_id, nombre, ambiente, key_hash, key_hint, created_at, expira_at, revocada_at) VALUES
        ('${uid(3)}', '${ACME}', 'ERP', '1', '${hash('a')}', 'sk_test_…aaaa', '2026-01-01', NULL, NULL),
        ('${uid(4)}', '${BETA}', 'Tienda', '2', '${hash('b')}', 'sk_live_…bbbb', '2026-01-01', now() - interval '1 minute', NULL),
        ('${uid(5)}', '${BETA}', 'Vieja', '2', '${hash('c')}', 'sk_live_…cccc', '2026-02-01', now() - interval '1 minute', now())`,
    );
  });

  const names = async (query: Parameters<typeof service.findAll>[0]) =>
    (await service.findAll(query)).data.map((key) => key.nombre);

  it('lista las de todos los tenants, sin el hash', async () => {
    const { data, hasMore, nextCursor } = await service.findAll({});
    expect(data.map((key) => [key.nombre, key.estado])).toEqual([
      ['Vieja', 'REVOCADA'],
      ['Tienda', 'VENCIDA'],
      ['ERP', 'VIGENTE'],
    ]);
    expect({ hasMore, nextCursor }).toEqual({
      hasMore: false,
      nextCursor: null,
    });
    expect(data[2]).toEqual({
      id: uid(3),
      nombre: 'ERP',
      ambiente: '1',
      keyHint: 'sk_test_…aaaa',
      estado: 'VIGENTE',
      tenantId: ACME,
      tenantNombre: 'Acme',
      expiraAt: null,
      ultimoUsoAt: null,
      revocadaAt: null,
      createdAt: expect.any(Date) as Date,
    });
  });

  it('pagina sin repetir ni saltear keys', async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await service.findAll({ limit: 1, cursor });
      seen.push(...page.data.map((key) => key.nombre));
      cursor = page.nextCursor ?? undefined;
    } while (cursor && seen.length < 5);
    expect(seen).toEqual(['Vieja', 'Tienda', 'ERP']);
  });

  it('filtra por texto, tenant, ambiente y estado', async () => {
    expect(await names({ q: 'erp' })).toEqual(['ERP']);
    expect(await names({ q: 'beta_' })).toEqual(['Vieja', 'Tienda']);
    expect(await names({ q: '%' })).toEqual([]);
    expect(await names({ tenantId: ACME })).toEqual(['ERP']);
    expect(await names({ ambiente: Ambiente.PRODUCCION })).toEqual([
      'Vieja',
      'Tienda',
    ]);
    expect(await names({ estado: EstadoApiKey.VIGENTE })).toEqual(['ERP']);
    expect(await names({ estado: EstadoApiKey.VENCIDA })).toEqual(['Tienda']);
    expect(await names({ estado: EstadoApiKey.REVOCADA })).toEqual(['Vieja']);
    expect(
      await names({ q: 'beta', tenantId: BETA, estado: EstadoApiKey.VENCIDA }),
    ).toEqual(['Tienda']);
  });

  it('revoca la key de cualquier tenant una sola vez y deja las demás', async () => {
    expect(await repository.findActiveByHash(hash('a'))).toBeDefined();
    expect(await service.revoke(uid(3), 'super-1')).toMatchObject({
      id: uid(3),
      estado: 'REVOCADA',
      tenantNombre: 'Acme',
      revocadaAt: expect.any(Date) as Date,
    });
    expect(await repository.findActiveByHash(hash('a'))).toBeUndefined();
    await expect(service.revoke(uid(3), 'super-1')).rejects.toThrow(
      'ya revocada',
    );
    await expect(service.revoke(uid(9), 'super-1')).rejects.toThrow(
      'no encontrada',
    );
    expect(await names({ estado: EstadoApiKey.VENCIDA })).toEqual(['Tienda']);
  });
});
