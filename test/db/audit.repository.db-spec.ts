import { DatabaseService } from '../../src/database';
import { AuditRepository } from '../../src/common/services/audit.repository';
import { AuditService } from '../../src/common/services/audit.service';
import { connectTestDatabase } from './connect';

const id = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;

describe('AuditRepository', () => {
  let db: DatabaseService;
  let repository: AuditRepository;
  let service: AuditService;

  beforeAll(async () => {
    db = await connectTestDatabase();
    repository = new AuditRepository(db);
    service = new AuditService(repository);
  });

  beforeEach(async () => {
    await db.query('TRUNCATE auditoria');
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  const seed = () =>
    db.query(
      `INSERT INTO auditoria (tenant_id, accion, recurso, recurso_id, created_at) VALUES
        ('${id(1)}', 'CREATE', 'a', '1', '2026-01-01'),
        ('${id(1)}', 'UPDATE', 'a', '2', '2026-01-02'),
        ('${id(2)}', 'CREATE', 'b', '3', '2026-01-03')`,
    );

  const ids = async (filters: Parameters<AuditService['search']>[0]) =>
    (await service.search(filters)).data.map((row) => row.recurso_id);

  it('filtra, ordena y pagina sin mezclar tenants', async () => {
    await seed();
    expect(await ids({})).toEqual(['3', '2', '1']);
    expect(await ids({ tenantId: id(1) })).toEqual(['2', '1']);
    expect(await ids({ tenantId: id(1), accion: 'CREATE' })).toEqual(['1']);
    expect(await ids({ recurso: 'a', recursoId: '2' })).toEqual(['2']);
    expect(
      await ids({ fechaDesde: '2026-01-02', fechaHasta: '2026-01-02' }),
    ).toEqual(['2']);
    expect(await service.search({ limit: 2, page: 2 })).toMatchObject({
      total: 3,
      page: 2,
      totalPages: 2,
      data: [{ recurso_id: '1' }],
    });
  });

  it('devuelve las columnas de la tabla en snake_case y en su orden', async () => {
    await seed();
    const columns = await db.query('SELECT * FROM auditoria LIMIT 0');
    const [row] = (await service.search({})).data;
    expect(Object.keys(row)).toEqual(columns.fields.map((f) => f.name));
    expect(row.created_at).toBeInstanceOf(Date);
  });

  it('guarda el registro con sus valores por defecto y null', async () => {
    await service.log({
      accion: 'CREATE',
      recurso: 'x',
      usuarioEmail: '',
      ipAddress: '10.0.0.1',
      datosNuevos: { a: null, b: undefined, c: [1] },
      duracionMs: 0,
    });
    const stored = await db.queryOne<Record<string, unknown>>(
      'SELECT * FROM auditoria',
    );
    expect(stored).toMatchObject({
      usuario_id: null,
      usuario_email: null,
      ip_address: '10.0.0.1',
      datos_anteriores: null,
      datos_nuevos: { a: null, c: [1] },
      metadata: null,
      exitoso: true,
      duracion_ms: 0,
    });
    expect(stored!.datos_nuevos).not.toHaveProperty('b');
  });

  it('devuelve un JSON de texto sin volver a interpretarlo', async () => {
    await repository.insert({
      accion: 'A',
      recurso: 'x',
      datos_anteriores: '1',
      datos_nuevos: 'true',
      metadata: '{}',
    });
    const [row] = (await service.search({})).data;
    expect([row.datos_anteriores, row.datos_nuevos, row.metadata]).toEqual([
      '1',
      'true',
      '{}',
    ]);
  });

  it('log no falla aunque la base rechace el registro', async () => {
    await expect(
      service.log({ accion: 'A', recurso: 'x', ipAddress: 'no-es-ip' }),
    ).resolves.toBeUndefined();
    expect(await repository.count({})).toBe(0);
  });

  it('rechaza un límite negativo en vez de ignorarlo', async () => {
    await expect(service.search({ limit: -1 })).rejects.toMatchObject({
      code: '2201W',
    });
  });
});
