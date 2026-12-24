import { createCache } from 'cache-manager';
import { EmisionCacheService } from '../../src/common/cache/emision-cache.service';
import { PuntosEmisionRepository } from '../../src/modules/puntos-emision/puntos-emision.repository';
import { Ambiente } from '../../src/modules/sri/constants';
import { connectTestDatabase, type TestDatabase } from './connect';

const id = (n: number) =>
  `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const EMISOR_A = id(1);
const EMISOR_B = id(2);

describe('PuntosEmisionRepository', () => {
  let db: TestDatabase;
  let repository: PuntosEmisionRepository;

  beforeAll(async () => {
    db = await connectTestDatabase();
    repository = new PuntosEmisionRepository(
      db,
      new EmisionCacheService(createCache()),
    );
  });

  beforeEach(async () => {
    await db.query('TRUNCATE emisores CASCADE');
    await db.query(
      `INSERT INTO emisores (id, ruc, razon_social, direccion_matriz)
       VALUES ('${EMISOR_A}', '1', 'A', 'Quito'), ('${EMISOR_B}', '2', 'B', 'Quito')`,
    );
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  const crear = (
    overrides: Partial<
      Parameters<typeof repository.createConSecuenciales>[0]
    > = {},
  ) =>
    repository.createConSecuenciales({
      emisorId: EMISOR_A,
      establecimiento: '001',
      direccion: 'Quito',
      puntoEmision: '001',
      descripcion: 'Caja',
      tiposComprobante: ['04', '01'],
      ...overrides,
    });
  const contar = async () => {
    const { rows } = await db.query(
      `SELECT (SELECT count(*)::int FROM establecimientos) AS establecimientos,
              (SELECT count(*)::int FROM puntos_emision) AS puntos,
              (SELECT count(*)::int FROM secuenciales) AS secuenciales`,
    );
    return rows[0] as Record<string, number>;
  };

  it('crea establecimiento, punto y secuenciales en 0', async () => {
    const creado = await crear();
    expect(creado.establecimientoCreado).toBe(true);

    expect(await repository.findOne(EMISOR_A, creado.id)).toEqual({
      id: creado.id,
      emisor_id: EMISOR_A,
      establecimiento_id: expect.any(String) as string,
      establecimiento: '001',
      punto_emision: '001',
      direccion: 'Quito',
      descripcion: 'Caja',
      estado: 'ACTIVO',
      created_at: expect.any(Date) as Date,
    });
    expect(
      (await repository.findSecuenciales(creado.id, Ambiente.PRUEBAS)).map(
        (row) => [row.tipo_comprobante, row.ultimo_secuencial],
      ),
    ).toEqual([
      ['01', 0],
      ['04', 0],
    ]);
  });

  it('reutiliza el establecimiento y cambia su dirección solo si se indica', async () => {
    await crear();
    const segundo = await crear({ puntoEmision: '002', direccion: null });
    expect(segundo.establecimientoCreado).toBe(false);
    const direcciones = async () =>
      (await repository.findManyByEmisor(EMISOR_A)).map((row) => row.direccion);
    expect(await direcciones()).toEqual(['Quito', 'Quito']);

    await crear({ puntoEmision: '003', direccion: 'Loja' });
    expect(await direcciones()).toEqual(['Loja', 'Loja', 'Loja']);
    expect((await contar()).establecimientos).toBe(1);
  });

  it.each([
    ['un secuencial inválido', { tiposComprobante: ['01', 'largo'] }, '22001'],
    ['un secuencial repetido', { tiposComprobante: ['01', '01'] }, '23505'],
    ['una descripción muy larga', { descripcion: 'x'.repeat(101) }, '22001'],
    ['un establecimiento nuevo sin dirección', { direccion: null }, '23502'],
  ])('no deja nada a medias con %s', async (_caso, overrides, code) => {
    await expect(crear(overrides)).rejects.toMatchObject({ code });
    expect(await contar()).toEqual({
      establecimientos: 0,
      puntos: 0,
      secuenciales: 0,
    });
  });

  it('un punto repetido no cambia la dirección del establecimiento', async () => {
    const { id: punto } = await crear();
    await expect(crear({ direccion: 'Loja' })).rejects.toMatchObject({
      code: '23505',
    });
    expect((await repository.findOne(EMISOR_A, punto))!.direccion).toBe(
      'Quito',
    );
  });

  it('al crear el mismo punto en simultáneo solo queda uno completo', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => crear()),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await contar()).toEqual({
      establecimientos: 1,
      puntos: 1,
      secuenciales: 4,
    });
  });

  it('no encuentra el punto de otro emisor', async () => {
    const { id: punto } = await crear();
    expect(await repository.findOne(EMISOR_B, punto)).toBeUndefined();
    expect(await repository.findManyByEmisor(EMISOR_B)).toEqual([]);
    expect(
      await repository.findSecuencialesByEmisor(EMISOR_B, Ambiente.PRUEBAS),
    ).toEqual([]);
    expect(await repository.existsByCodigo(EMISOR_A, '001', '001')).toBe(true);
    expect(await repository.existsByCodigo(EMISOR_B, '001', '001')).toBe(false);
    expect(await repository.existsByCodigo(EMISOR_A, '001', '002')).toBe(false);
    expect(await repository.establecimientoExists(EMISOR_A, '001')).toBe(true);
    expect(await repository.establecimientoExists(EMISOR_A, '002')).toBe(false);
    expect(await repository.establecimientoExists(EMISOR_B, '001')).toBe(false);
    expect(await repository.emisorExists(EMISOR_A)).toBe(true);
    expect(await repository.emisorExists(id(9))).toBe(false);
  });

  it('lista por establecimiento, punto y tipo', async () => {
    await crear({ establecimiento: '002' });
    await crear({ puntoEmision: '002' });
    await crear();
    await crear({ emisorId: EMISOR_B });

    const puntos = await repository.findManyByEmisor(EMISOR_A);
    expect(
      puntos.map((p) => `${p.establecimiento}-${p.punto_emision}`),
    ).toEqual(['001-001', '001-002', '002-001']);
    const secuenciales = await repository.findSecuencialesByEmisor(
      EMISOR_A,
      Ambiente.PRUEBAS,
    );
    expect(
      secuenciales.map(
        (s) => `${s.establecimiento}-${s.punto_emision}-${s.tipo_comprobante}`,
      ),
    ).toEqual([
      '001-001-01',
      '001-001-04',
      '001-002-01',
      '001-002-04',
      '002-001-01',
      '002-001-04',
    ]);
  });

  it('actualiza solo el punto, la dirección y el secuencial indicados', async () => {
    const { id: uno } = await crear();
    const { id: dos } = await crear({ establecimiento: '002' });

    await repository.update(uno, {
      estado: 'INACTIVO',
      descripcion: undefined,
    });
    await repository.updateDireccion(uno, 'Cuenca');
    const secuencial = await repository.updateSecuencial(
      uno,
      '01',
      7,
      Ambiente.PRUEBAS,
    );

    expect(secuencial).toMatchObject({
      punto_emision_id: uno,
      tipo_comprobante: '01',
      ultimo_secuencial: 7,
    });
    expect(await repository.findOne(EMISOR_A, uno)).toMatchObject({
      estado: 'INACTIVO',
      descripcion: 'Caja',
      direccion: 'Cuenca',
    });
    expect(await repository.findOne(EMISOR_A, dos)).toMatchObject({
      estado: 'ACTIVO',
      direccion: 'Quito',
    });
    expect(
      (
        await repository.findSecuencialesByEmisor(EMISOR_A, Ambiente.PRUEBAS)
      ).map((row) => row.ultimo_secuencial),
    ).toEqual([7, 0, 0, 0]);
    expect(
      await repository.updateSecuencial(uno, '07', 1, Ambiente.PRUEBAS),
    ).toBeUndefined();
    await expect(
      repository.updateSecuencial(uno, '01', 1.5, Ambiente.PRUEBAS),
    ).rejects.toMatchObject({ code: '22P02' });
  });
});
