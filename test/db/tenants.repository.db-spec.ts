import { TenantsRepository } from '../../src/modules/tenants/tenants.repository';
import { connectTestDatabase, type TestDatabase } from './connect';

const id = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;

describe('TenantsRepository', () => {
  let db: TestDatabase;
  let repository: TenantsRepository;

  beforeAll(async () => {
    db = await connectTestDatabase();
    repository = new TenantsRepository(db);
    // Una base sin actualizar aún puede tener varios emisores por tenant
    await db.query(
      'ALTER TABLE emisores DROP CONSTRAINT emisores_tenant_id_key',
    );
  });

  beforeEach(async () => {
    await db.query('TRUNCATE tenants CASCADE');
    await db.query(
      `INSERT INTO tenants (id, nombre, plan, estado) VALUES
        ('${id(1)}', 'Uno', 'BASICO', 'ACTIVO'),
        ('${id(2)}', 'Dos', 'PRO', 'ACTIVO'),
        ('${id(3)}', 'Tres', 'PRO', 'INACTIVO')`,
    );
    await db.query(
      `INSERT INTO emisores (tenant_id, ruc, razon_social, direccion_matriz) VALUES
        ('${id(2)}', '0000000000001', 'A', 'Quito'),
        ('${id(2)}', '0000000000002', 'B', 'Quito'),
        ('${id(3)}', '0000000000003', 'C', 'Quito')`,
    );
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  it('lista por id con la cantidad de emisores de cada tenant', async () => {
    const rows = await repository.findMany({ limit: 10 });
    expect(rows.map((row) => [row.nombre, row.emisores_count])).toEqual([
      ['Uno', 0],
      ['Dos', 2],
      ['Tres', 1],
    ]);
  });

  it('combina cursor, filtros y límite', async () => {
    const names = async (filters: Parameters<typeof repository.findMany>[0]) =>
      (await repository.findMany(filters)).map((row) => row.nombre);

    expect(await names({ limit: 2 })).toEqual(['Uno', 'Dos']);
    expect(await names({ limit: 10, cursor: id(1) })).toEqual(['Dos', 'Tres']);
    expect(await names({ limit: 10, plan: 'PRO' })).toEqual(['Dos', 'Tres']);
    expect(
      await names({ limit: 10, plan: 'PRO', estado: 'ACTIVO', cursor: id(1) }),
    ).toEqual(['Dos']);
  });

  it('busca por parte del nombre y combina la búsqueda con los filtros', async () => {
    const names = async (
      filters: Omit<Parameters<typeof repository.findMany>[0], 'limit'>,
    ) =>
      (await repository.findMany({ limit: 10, ...filters })).map(
        (row) => row.nombre,
      );

    expect(await names({ q: 'S' })).toEqual(['Dos', 'Tres']);
    expect(await names({ q: 's', estado: 'ACTIVO' })).toEqual(['Dos']);
    expect(await names({ q: 's', cursor: id(2) })).toEqual(['Tres']);
    expect(await names({ q: 'nadie' })).toEqual([]);
  });

  it('busca los comodines de LIKE como texto', async () => {
    await db.query(
      `INSERT INTO tenants (id, nombre) VALUES
        ('${id(4)}', '100% Natural'), ('${id(5)}', 'a_b'), ('${id(6)}', 'c\\d')`,
    );
    const find = async (q: string) =>
      (await repository.findMany({ limit: 10, q })).map((row) => row.nombre);

    expect(await find('%')).toEqual(['100% Natural']);
    expect(await find('_')).toEqual(['a_b']);
    expect(await find('\\')).toEqual(['c\\d']);
  });

  it('rechaza un límite negativo en lugar de devolver todo', async () => {
    await expect(repository.findMany({ limit: -1 })).rejects.toMatchObject({
      code: '2201W',
    });
  });

  it('un límite ausente falla en lugar de devolver todo', async () => {
    await expect(
      repository.findMany({ limit: undefined as unknown as number }),
    ).rejects.toMatchObject({ code: '22P02' });
  });

  it('actualiza solo los campos indicados del tenant indicado', async () => {
    const before = await repository.findMany({ limit: 10 });
    await repository.update(id(1), { nombre: 'Nuevo', plan: undefined });
    const after = await repository.findMany({ limit: 10 });

    expect(after).toEqual([
      { ...before[0], nombre: 'Nuevo', updated_at: expect.any(Date) },
      before[1],
      before[2],
    ]);
    expect(after[0].updated_at!.getTime()).toBeGreaterThan(
      before[0].updated_at!.getTime(),
    );
  });

  it('crea y encuentra un tenant', async () => {
    const created = await repository.create({
      nombre: 'Cuatro',
      plan: 'PRO',
      estado: 'ACTIVO',
    });
    expect(await repository.findById(created.id)).toEqual({
      ...created,
      emisores_count: 0,
    });
    expect(await repository.findById(id(9))).toBeUndefined();
  });
});
