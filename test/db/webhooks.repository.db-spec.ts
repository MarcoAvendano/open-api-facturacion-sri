import { DatabaseService } from '../../src/database';
import { WebhooksRepository } from '../../src/modules/webhooks/webhooks.repository';
import { connectTestDatabase } from './connect';

const id = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;

describe('WebhooksRepository', () => {
  let db: DatabaseService;
  let repository: WebhooksRepository;

  beforeAll(async () => {
    db = await connectTestDatabase();
    repository = new WebhooksRepository(db);
  });

  beforeEach(async () => {
    await db.query('TRUNCATE tenants, emisores, webhook_configs CASCADE');
    await db.query(
      `INSERT INTO tenants (id, nombre) VALUES ('${id(1)}', 'Uno'), ('${id(2)}', 'Dos')`,
    );
    await db.query(
      `INSERT INTO emisores (id, tenant_id, ruc, razon_social, direccion_matriz) VALUES
        ('${id(1)}', '${id(1)}', '0000000000001', 'A', 'Quito'),
        ('${id(2)}', '${id(2)}', '0000000000002', 'B', 'Quito')`,
    );
    await db.query(
      `INSERT INTO webhook_configs
        (id, tenant_id, emisor_id, nombre, url, eventos, secreto, activo, created_at) VALUES
        ('${id(1)}', '${id(1)}', '${id(1)}', 'a', 'http://a', '{comprobante.autorizado}', 's1', true, '2026-01-01'),
        ('${id(2)}', '${id(1)}', NULL, 'b', 'http://b', '{comprobante.autorizado,comprobante.anulado}', 's2', true, '2026-01-02'),
        ('${id(3)}', '${id(2)}', '${id(2)}', 'c', 'http://c', '{comprobante.autorizado}', 's3', true, '2026-01-03'),
        ('${id(4)}', NULL, NULL, 'd', 'http://d', '{comprobante.anulado}', 's4', false, '2026-01-04')`,
    );
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  const names = (rows: { nombre: string }[]) => rows.map((row) => row.nombre);

  it('lista por fecha descendente, con filtro opcional de emisor', async () => {
    expect(names(await repository.findMany())).toEqual(['d', 'c', 'b', 'a']);
    expect(names(await repository.findMany(''))).toEqual(['d', 'c', 'b', 'a']);
    expect(names(await repository.findMany(id(1)))).toEqual(['a']);
  });

  it('nunca devuelve webhooks de otro tenant', async () => {
    expect(names(await repository.findManyByTenant(id(1)))).toEqual(['b', 'a']);
    expect(names(await repository.findManyByTenant(id(1), id(1)))).toEqual([
      'a',
    ]);
    expect(await repository.findManyByTenant(id(1), id(2))).toEqual([]);
    expect(
      await repository.findManyByTenant(null as unknown as string),
    ).toEqual([]);
  });

  it('busca por id y devuelve el dueño', async () => {
    expect(await repository.findById(id(1))).toMatchObject({
      nombre: 'a',
      secreto: 's1',
      eventos: ['comprobante.autorizado'],
      created_at: expect.any(Date) as Date,
    });
    expect(await repository.findById(id(9))).toBeUndefined();
    expect(await repository.findOwner(id(1))).toEqual({ tenant_id: id(1) });
    expect(await repository.findOwner(id(4))).toEqual({ tenant_id: null });
    expect(await repository.findOwner(id(9))).toBeUndefined();
  });

  it('crea con eventos que requieren escape en el arreglo', async () => {
    const eventos = ['a,b', 'c"d', 'e\\f', '{g}', 'NULL', ''];
    const created = await repository.create({
      nombre: 'n',
      url: 'http://n',
      eventos,
      emisor_id: null,
      tenant_id: null,
      secreto: 's',
      reintentos_max: 3,
    });
    expect(created.eventos).toEqual(eventos);
    expect(created.activo).toBe(true);
    const stored = await db.queryOne<{ eventos: string[] }>(
      'SELECT eventos FROM webhook_configs WHERE id = $1',
      [created.id],
    );
    expect(stored).toEqual({ eventos });
  });

  it('actualiza solo los campos definidos y escribe null', async () => {
    const before = (await repository.findById(id(1)))!;
    const updated = await repository.update(id(1), {
      nombre: 'z',
      url: undefined,
      eventos: [],
      activo: null,
    });
    expect(updated).toEqual({
      ...before,
      nombre: 'z',
      eventos: [],
      activo: null,
      updated_at: expect.any(Date) as Date,
    });
    expect(updated!.updated_at!.getTime()).toBeGreaterThan(
      before.updated_at!.getTime(),
    );
    expect((await repository.findById(id(2)))!.nombre).toBe('b');
    await expect(
      repository.update(id(1), { nombre: null as unknown as string }),
    ).rejects.toMatchObject({ code: '23502' });
  });

  it('encuentra solo los activos suscritos al evento y al emisor', async () => {
    const urls = async (evento: string, emisorId?: string) =>
      (await repository.findSubscribed(evento, emisorId))
        .map((row) => row.url)
        .sort();

    expect(await urls('comprobante.autorizado', id(1))).toEqual([
      'http://a',
      'http://b',
    ]);
    expect(await urls('comprobante.anulado')).toEqual(['http://b']);
    expect(await urls('comprobante')).toEqual([]);
  });

  it('guarda el payload tal cual y pagina los logs del webhook', async () => {
    const payload = { a: null, b: [1, 'x'], c: { d: '2' }, e: undefined };
    const log = {
      config_id: id(1),
      evento: 'comprobante.autorizado',
      payload,
      status_code: null,
      respuesta: null,
      intento: 1,
      exitoso: false,
      error: null,
      tiempo_respuesta_ms: 5,
    };
    await repository.insertLog(log);
    await repository.insertLog({ ...log, intento: 2 });
    await repository.insertLog({ ...log, config_id: id(2) });
    await db.query(
      `UPDATE webhook_logs SET created_at = '2026-01-01'::timestamptz + intento * interval '1 day'`,
    );

    expect(await repository.countLogs(id(1))).toBe(2);
    const [first] = await repository.findLogs(id(1), 1, 0);
    expect(first).toEqual({
      id: expect.any(String) as string,
      evento: 'comprobante.autorizado',
      payload: { a: null, b: [1, 'x'], c: { d: '2' } },
      status_code: null,
      respuesta: null,
      intento: 2,
      exitoso: false,
      error: null,
      tiempo_respuesta_ms: 5,
      created_at: expect.any(Date) as Date,
    });
    expect((await repository.findLogs(id(1), 1, 1))[0].intento).toBe(1);
    expect(await repository.findLogs(id(1), 0, 0)).toEqual([]);
  });

  it('devuelve un payload JSON de texto sin volver a interpretarlo', async () => {
    await db.query(
      `INSERT INTO webhook_logs (config_id, evento, payload) VALUES ($1, 'e', '"123"')`,
      [id(1)],
    );
    expect((await repository.findLogs(id(1), 10, 0))[0].payload).toBe('123');
  });

  it('rechaza LIMIT y OFFSET negativos en vez de ignorarlos', async () => {
    await expect(repository.findLogs(id(1), -1, 0)).rejects.toMatchObject({
      code: '2201W',
    });
    await expect(repository.findLogs(id(1), 10, -1)).rejects.toMatchObject({
      code: '2201X',
    });
  });
});
