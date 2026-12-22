import { ConfigService } from '@nestjs/config';
import { createCache } from 'cache-manager';
import { EmisionCacheService } from '../../src/common/cache/emision-cache.service';
import { EmisoresRepository } from '../../src/modules/emisores/emisores.repository';
import { PuntosEmisionRepository } from '../../src/modules/puntos-emision/puntos-emision.repository';
import { SriRepositoryService } from '../../src/modules/sri/services/sri-repository.service';
import { connectTestDatabase, type TestDatabase } from './connect';

const id = (n: number) =>
  `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const RUC_A = '1790000000001';
const RUC_B = '1790000000002';

describe('Caché de emisión: refleja cada cambio enseguida', () => {
  let db: TestDatabase;
  let sri: SriRepositoryService;
  let emisores: EmisoresRepository;
  let puntos: PuntosEmisionRepository;
  let consultas: jest.SpyInstance;

  beforeAll(async () => {
    db = await connectTestDatabase();
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  beforeEach(async () => {
    const cache = createCache();
    const emision = new EmisionCacheService(cache);
    sri = new SriRepositoryService(
      db,
      { get: (_: string, d?: unknown) => d } as ConfigService,
      cache,
    );
    emisores = new EmisoresRepository(db, emision);
    puntos = new PuntosEmisionRepository(db, emision);
    await db.query('TRUNCATE emisores CASCADE');
    await db.query(
      `INSERT INTO emisores (id, ruc, razon_social, direccion_matriz, certificado_nombre, certificado_p12, certificado_password_encrypted)
       VALUES ('${id(1)}', '${RUC_A}', 'A', 'Quito', 'a', '\\x01', 'x'),
              ('${id(2)}', '${RUC_B}', 'B', 'Quito', 'b', '\\x01', 'x')`,
    );
    await db.query(
      `INSERT INTO establecimientos (id, emisor_id, codigo, direccion)
       VALUES ('${id(11)}', '${id(1)}', '001', 'Quito')`,
    );
    await db.query(
      `INSERT INTO puntos_emision (id, establecimiento_id, codigo)
       VALUES ('${id(21)}', '${id(11)}', '001'), ('${id(22)}', '${id(11)}', '002')`,
    );
    // Todo queda en caché antes de cada cambio
    await sri.findEmisorByRuc(RUC_A);
    await sri.findEmisorByRuc(RUC_B);
    await sri.findPuntoEmision(id(1), '001', '001');
    await sri.findPuntoEmision(id(1), '001', '002');
    consultas = jest.spyOn(db, 'orm', 'get');
  });

  afterEach(() => consultas.mockRestore());

  const nuevo = {
    certificado_nombre: 'nuevo',
    certificado_p12: Buffer.from([2]),
    certificado_password_encrypted: 'y',
    certificado_valido_hasta: new Date('2030-01-01'),
    certificado_sujeto: 's',
  };
  const { certificado_nombre: _nombre, ...sinNombre } = nuevo;

  it.each<[string, () => Promise<unknown>, object | null]>([
    ['desactivar', () => emisores.update(id(1), { estado: 'INACTIVO' }), null],
    [
      'quitar el certificado',
      () => emisores.clearCertificado(id(1)),
      { certificado_nombre: 'a', tiene_p12: false, tiene_password: false },
    ],
    [
      'eliminar el certificado por nombre',
      () => emisores.clearCertificadoByNombre('a', 'todos'),
      { certificado_nombre: null, tiene_p12: false },
    ],
    [
      'vincular un certificado',
      () => emisores.linkCertificado(id(1), nuevo),
      { certificado_nombre: 'nuevo', tiene_p12: true },
    ],
    [
      'vincular un certificado por RUC',
      () => emisores.linkCertificadoByRuc(RUC_A, nuevo),
      { certificado_nombre: 'nuevo', tiene_p12: true },
    ],
  ])('%s', async (_caso, cambiar, esperado) => {
    await cambiar();
    const emisor = await sri.findEmisorByRuc(RUC_A);
    if (esperado) expect(emisor).toMatchObject(esperado);
    else expect(emisor).toBeNull();

    // El otro emisor sigue en caché
    consultas.mockClear();
    expect((await sri.findEmisorByRuc(RUC_B))?.id).toBe(id(2));
    expect(consultas).not.toHaveBeenCalled();
  });

  it('subir un certificado a un emisor que no tenía', async () => {
    await emisores.clearCertificado(id(1));
    expect((await sri.findEmisorByRuc(RUC_A))?.tiene_p12).toBe(false);
    await emisores.saveCertificado(id(1), sinNombre);
    expect((await sri.findEmisorByRuc(RUC_A))?.tiene_p12).toBe(true);
  });

  it('desactivar un punto de emisión, sin tocar los demás', async () => {
    await puntos.update(id(21), { estado: 'INACTIVO' });
    expect(await sri.findPuntoEmision(id(1), '001', '001')).toBeNull();
    consultas.mockClear();
    expect(await sri.findPuntoEmision(id(1), '001', '002')).toMatchObject({
      punto_emision_id: id(22),
    });
    expect(consultas).not.toHaveBeenCalled();
  });

  it('cambiar un emisor o un punto que no existe no falla', async () => {
    await emisores.update(id(99), { estado: 'INACTIVO' });
    await puntos.update(id(99), { estado: 'INACTIVO' });
  });
});
