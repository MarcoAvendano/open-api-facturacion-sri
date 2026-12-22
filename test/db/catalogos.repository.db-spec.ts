import { DatabaseService } from '../../src/database';
import { CatalogosRepository } from '../../src/modules/catalogos/catalogos.repository';
import { CatalogosVigentesRepository } from '../../src/modules/sri/catalogos-vigentes.repository';
import { connectTestDatabase } from './connect';

describe('Repositories de catálogos', () => {
  let db: DatabaseService;
  let repository: CatalogosRepository;
  let vigentes: CatalogosVigentesRepository;

  beforeAll(async () => {
    db = await connectTestDatabase();
    repository = new CatalogosRepository(db);
    vigentes = new CatalogosVigentesRepository(db);
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  const create = (codigo: string, vigente_hasta: string | null = null) =>
    repository.create({
      tipo: 'RENTA',
      codigo,
      descripcion: 'Prueba',
      porcentaje: 1.75,
      vigente_desde: '2020-12-31',
      vigente_hasta,
      activo: true,
    });

  it('crea una retención sin alterar porcentaje ni fechas', async () => {
    const created = await create('T1', '2020-12-31T23:00:00Z');
    expect(created).toMatchObject({
      porcentaje: '1.75',
      vigente_desde: new Date(2020, 11, 31),
      vigente_hasta: new Date(2020, 11, 31),
    });
    expect(await repository.findById(created.id)).toEqual(created);
    expect(await repository.existsByCodigo('RENTA', 'T1')).toBe(true);
    expect(await repository.existsByCodigo('IVA', 'T1')).toBe(false);
  });

  it('rechaza una fecha inexistente en lugar de corregirla', async () => {
    await expect(create('T2', '2020-02-30')).rejects.toMatchObject({
      code: '22008',
    });
    expect(await repository.existsByCodigo('RENTA', 'T2')).toBe(false);
  });

  it('actualiza solo lo indicado y permite quitar vigente_hasta', async () => {
    const created = await create('T3', '2030-01-01');
    const updated = await repository.update(created.id, {
      porcentaje: 0,
      vigente_hasta: null,
    });
    expect(updated).toEqual({
      ...created,
      porcentaje: '0.00',
      vigente_hasta: null,
      updated_at: expect.any(Date),
    });
  });

  it('lista por tipo y código, con o sin inactivas', async () => {
    const { id } = await create('T4');
    await repository.update(id, { activo: false });

    const active = await repository.findAll(false);
    const all = await repository.findAll(true);
    expect(active.some((row) => row.id === id)).toBe(false);
    expect(all.some((row) => row.id === id)).toBe(true);

    const { rows } = await db.query<{ id: string }>(
      'SELECT id FROM catalogo_retenciones ORDER BY tipo, codigo, id',
    );
    expect(all.map((row) => row.id).sort()).toEqual(
      rows.map((row) => row.id).sort(),
    );
    expect(active.length).toBeGreaterThan(10);
  });

  it('considera vigente hasta el último día inclusive', async () => {
    const { rows } = await db.query<{ hoy: string; ayer: string }>(
      `SELECT CURRENT_DATE::text AS hoy, (CURRENT_DATE - 1)::text AS ayer`,
    );
    await create('HOY', rows[0].hoy);
    await create('AYER', rows[0].ayer);
    await create('SIEMPRE');

    const codes = (await vigentes.findRetenciones()).map((row) => row.codigo);
    expect(codes).toEqual(expect.arrayContaining(['HOY', 'SIEMPRE']));
    expect(codes).not.toContain('AYER');
  });

  it('une cada tarifa con su impuesto', async () => {
    const { rows } = await db.query(
      `SELECT t.codigo_porcentaje, t.descripcion, t.porcentaje,
              i.codigo AS impuesto_codigo, i.nombre AS impuesto_nombre
       FROM catalogo_tarifas_impuesto t JOIN catalogo_impuestos i ON i.id = t.impuesto_id
       WHERE t.activo AND (t.vigente_hasta IS NULL OR t.vigente_hasta >= CURRENT_DATE)`,
    );
    const tarifas = await vigentes.findTarifas();
    expect(tarifas.length).toBeGreaterThan(0);
    expect(tarifas).toHaveLength(rows.length);
    expect(tarifas).toEqual(expect.arrayContaining(rows));
  });

  it('excluye los códigos inactivos de cada catálogo simple', async () => {
    const catalogs = [
      ['catalogo_formas_pago', () => vigentes.findFormasPago()],
      [
        'catalogo_tipos_identificacion',
        () => vigentes.findTiposIdentificacion(),
      ],
      ['catalogo_documentos_sustento', () => vigentes.findDocumentosSustento()],
      ['catalogo_motivos_traslado', () => vigentes.findMotivosTraslado()],
    ] as const;

    for (const [table, find] of catalogs) {
      await db.query(
        `INSERT INTO ${table} (codigo, descripcion, activo) VALUES ('ZA', 'Activo', true), ('ZI', 'Inactivo', false)`,
      );
      const rows = await find();
      expect(rows).toContainEqual(
        expect.objectContaining({ codigo: 'ZA', descripcion: 'Activo' }),
      );
      expect(rows.map((row) => row.codigo)).not.toContain('ZI');
    }
  });
});
