import { Logger } from '@nestjs/common';
import { EventOwnerRepository } from '../../src/common/events/event-owner.repository';
import { EventOwnerService } from '../../src/common/events/event-owner.service';
import { connectTestDatabase, type TestDatabase } from './connect';

const id = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
const RUC_A = '1790000000001';
const RUC_B = '1790000000002';
const RUC_COMPARTIDO = '1790000000003';
const RUC_SIN_TENANT = '1790000000004';
/** Clave de 49 dígitos con el RUC en las posiciones 11-23. */
const clave = (ruc: string, serie = '1') =>
  `01012026` + `01` + ruc + serie.padStart(26, '0');

describe('EventOwnerService', () => {
  let db: TestDatabase;
  let resolver: EventOwnerService;

  beforeAll(async () => {
    db = await connectTestDatabase();
    resolver = new EventOwnerService(new EventOwnerRepository(db));
    await db.query(
      `INSERT INTO tenants (id, nombre) VALUES ('${id(1)}', 'Uno'), ('${id(2)}', 'Dos')`,
    );
    // Una base sin actualizar aún puede repetir un RUC o el tenant
    await db.query(
      `ALTER TABLE emisores DROP CONSTRAINT emisores_ruc_key,
                            DROP CONSTRAINT emisores_tenant_id_key`,
    );
    await db.query(
      `INSERT INTO emisores (id, tenant_id, ruc, razon_social, direccion_matriz) VALUES
        ('${id(1)}', '${id(1)}', '${RUC_A}', 'A', 'Quito'),
        ('${id(2)}', '${id(2)}', '${RUC_B}', 'B', 'Quito'),
        ('${id(3)}', '${id(1)}', '${RUC_COMPARTIDO}', 'C', 'Quito'),
        ('${id(4)}', '${id(2)}', '${RUC_COMPARTIDO}', 'D', 'Quito'),
        ('${id(5)}', NULL, '${RUC_SIN_TENANT}', 'E', 'Quito')`,
    );
    await db.query(
      `INSERT INTO establecimientos (id, emisor_id, codigo, direccion) VALUES ('${id(2)}', '${id(2)}', '001', 'Quito')`,
    );
    await db.query(
      `INSERT INTO puntos_emision (id, establecimiento_id, codigo) VALUES ('${id(2)}', '${id(2)}', '001')`,
    );
    // La clave lleva el RUC de A, pero el comprobante guardado es de B.
    await db.query(
      `INSERT INTO comprobantes
        (emisor_id, punto_emision_id, tipo_comprobante, ambiente, secuencial, clave_acceso, fecha_emision)
       VALUES ('${id(2)}', '${id(2)}', '01', '1', '000000001', '${clave(RUC_A, '2')}', '2026-01-01')`,
    );
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  afterEach(() => jest.restoreAllMocks());

  const A = { emisorId: id(1), tenantId: id(1) };
  const B = { emisorId: id(2), tenantId: id(2) };

  it('resuelve primero por emisorId, sobre la clave y el RUC', async () => {
    expect(
      await resolver.resolve({
        emisorId: id(1),
        claveAcceso: clave(RUC_A, '2'),
        emisorRuc: RUC_B,
      }),
    ).toEqual(A);
  });

  it('un emisorId inexistente no se sustituye por otra pista', async () => {
    expect(
      await resolver.resolve({ emisorId: id(9), emisorRuc: RUC_A }),
    ).toBeUndefined();
  });

  it('después usa el comprobante guardado, sobre el RUC', async () => {
    expect(
      await resolver.resolve({
        claveAcceso: clave(RUC_A, '2'),
        emisorRuc: RUC_A,
      }),
    ).toEqual(B);
  });

  it('después usa emisorRuc, sobre el RUC de la clave', async () => {
    expect(
      await resolver.resolve({
        claveAcceso: clave(RUC_A),
        emisorRuc: RUC_B,
      }),
    ).toEqual(B);
  });

  it('sin emisorRuc usa las posiciones 11-23 de la clave', async () => {
    expect(await resolver.resolve({ claveAcceso: clave(RUC_A) })).toEqual(A);
  });

  it('un RUC compartido por varios emisores no tiene dueño', async () => {
    expect(
      await resolver.resolve({ emisorRuc: RUC_COMPARTIDO }),
    ).toBeUndefined();
    expect(
      await resolver.resolve({ claveAcceso: clave(RUC_COMPARTIDO) }),
    ).toBeUndefined();
  });

  it('una clave, un RUC o un payload desconocidos no tienen dueño', async () => {
    for (const payload of [
      { claveAcceso: clave('1790000000009') },
      { claveAcceso: 'no-es-una-clave' },
      { claveAcceso: `x${clave(RUC_A).slice(1)}` },
      { emisorRuc: '1790000000009' },
      {},
    ]) {
      expect(await resolver.resolve(payload)).toBeUndefined();
    }
  });

  it('un emisor sin tenant se conoce, pero no pertenece a ninguno', async () => {
    expect(await resolver.resolve({ emisorRuc: RUC_SIN_TENANT })).toEqual({
      emisorId: id(5),
      tenantId: null,
    });
  });

  it('un error de consulta se registra y cuenta como desconocido', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    expect(
      await resolver.resolve({
        emisorId: 'no-uuid',
        claveAcceso: clave(RUC_A),
      }),
    ).toBeUndefined();
    // Con los datos para reenviar el evento a mano
    expect(error).toHaveBeenCalledWith(
      expect.stringMatching(
        new RegExp(`dueño.*emisorId=no-uuid.*claveAcceso=${clave(RUC_A)}`),
      ),
    );
  });
});
