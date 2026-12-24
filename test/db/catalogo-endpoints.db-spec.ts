// Las respuestas HTTP y las filas de SQL directo llegan sin tipo
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import type { INestApplication } from '@nestjs/common';
import type request from 'supertest';
import { UserRole } from '../../src/modules/auth/dto/auth.dto';
import { crearAppCatalogo, token } from './catalogo-app';
import { connectTestDatabase, type TestDatabase } from './connect';

const A = '00000000-0000-0000-0000-00000000000a';
const B = '00000000-0000-0000-0000-00000000000b';
const CEDULA = '1710034065';

const cliente = {
  tipoIdentificacion: '05',
  identificacion: CEDULA,
  razonSocial: 'Juan Pérez',
};
const producto = { codigo: 'P-1', nombre: 'Servicio', precio: 10.5 };

describe.each([
  {
    ruta: '/clientes',
    alta: cliente,
    cambio: { razonSocial: 'Otro nombre' },
    duplicado: 'Ya existe un cliente con esa identificación',
    noEditable: { identificacion: '1710034073' },
  },
  {
    ruta: '/productos',
    alta: producto,
    cambio: { nombre: 'Otro nombre' },
    duplicado: 'Ya existe un producto con ese código',
    noEditable: { codigo: 'P-2' },
  },
])('$ruta', ({ ruta, alta, cambio, duplicado, noEditable }) => {
  let db: TestDatabase;
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  const tabla = ruta.slice(1);
  const adminA = token(UserRole.ADMIN, A);
  const userA = token(UserRole.USER, A);
  const adminB = token(UserRole.ADMIN, B);

  const crear = (auth = adminA, body: object = alta) =>
    http.post(ruta).set('Authorization', auth).send(body);
  const filas = async () =>
    (await db.query(`SELECT * FROM ${tabla} ORDER BY tenant_id`)).rows;

  beforeAll(async () => {
    db = await connectTestDatabase();
    ({ app, http } = await crearAppCatalogo(db));
  });

  afterAll(async () => {
    // Cierra también el pool: Nest llama a onModuleDestroy del DatabaseService
    await app.close();
  });

  beforeEach(async () => {
    await db.query('TRUNCATE tenants CASCADE');
    await db.query(
      `INSERT INTO tenants (id, nombre) VALUES ('${A}', 'A'), ('${B}', 'B')`,
    );
  });

  it('crea, lee, edita, da de baja y reactiva', async () => {
    const creado = (await crear(userA).expect(201)).body;
    expect(creado).toMatchObject({
      ...alta,
      estado: 'ACTIVO',
      origen: 'PORTAL',
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    const url = `${ruta}/${creado.id}`;
    const leido = await http.get(url).set('Authorization', userA).expect(200);
    expect(leido.body).toEqual(creado);

    const editado = await http
      .patch(url)
      .set('Authorization', userA)
      .send(cambio)
      .expect(200);
    expect(editado.body).toMatchObject({ ...alta, ...cambio });

    await http.delete(url).set('Authorization', userA).expect(403);
    const baja = await http.delete(url).set('Authorization', adminA);
    expect([baja.status, baja.body.estado]).toEqual([200, 'INACTIVO']);
    await http.post(`${url}/reactivar`).set('Authorization', userA).expect(403);
    const alta2 = await http
      .post(`${url}/reactivar`)
      .set('Authorization', adminA);
    expect([alta2.status, alta2.body.estado]).toEqual([200, 'ACTIVO']);
  });

  it('409 con id y estado, también inactivo, sin cambiar nada', async () => {
    const { id } = (await crear().expect(201)).body;
    await http.delete(`${ruta}/${id}`).set('Authorization', adminA);
    const antes = await filas();
    const res = await crear().expect(409);
    expect(res.body).toEqual({
      success: false,
      error: duplicado,
      id,
      estado: 'INACTIVO',
    });
    expect(await filas()).toEqual(antes);
  });

  it('dos altas simultáneas dejan una sola fila', async () => {
    const estados = (await Promise.all([crear(), crear(), crear()])).map(
      (r) => r.status,
    );
    expect(estados.sort()).toEqual([201, 409, 409]);
    expect(await filas()).toHaveLength(1);
  });

  it('aísla los tenants aunque repitan la clave', async () => {
    const a = (await crear(adminA).expect(201)).body;
    const b = (await crear(adminB).expect(201)).body;
    expect(b.id).not.toBe(a.id);
    const lista = await http.get(ruta).set('Authorization', adminB);
    expect(lista.body.data).toEqual([b]);
    for (const res of [
      await http.get(`${ruta}/${a.id}`).set('Authorization', adminB),
      await http
        .patch(`${ruta}/${a.id}`)
        .set('Authorization', adminB)
        .send(cambio),
      await http.delete(`${ruta}/${a.id}`).set('Authorization', adminB),
      await http.post(`${ruta}/${a.id}/reactivar`).set('Authorization', adminB),
    ]) {
      expect(res.status).toBe(404);
    }
    const propio = await http
      .get(`${ruta}/${a.id}`)
      .set('Authorization', adminA);
    expect(propio.body).toEqual(a);
  });

  it('el tenant nunca sale del cuerpo y la clave no se edita', async () => {
    await crear(adminA, { ...alta, tenantId: B }).expect(400);
    await crear(adminA, { ...alta, origen: 'API' }).expect(400);
    expect(await filas()).toEqual([]);
    const { id } = (await crear().expect(201)).body;
    const antes = await filas();
    await http
      .patch(`${ruta}/${id}`)
      .set('Authorization', adminA)
      .send(noEditable)
      .expect(400);
    expect(await filas()).toEqual(antes);
  });

  it('sin tenant responde 403', async () => {
    const root = token(UserRole.SUPERADMIN);
    await http.get(ruta).set('Authorization', root).expect(403);
    await crear(root).expect(403);
    expect(await filas()).toEqual([]);
  });

  it('niega la API key y la petición sin sesión', async () => {
    await http.get(ruta).set('X-API-Key', 'sk').expect(403);
    await http.post(ruta).set('X-API-Key', 'sk').send(alta).expect(403);
    await http.get(ruta).expect(401);
    expect(await filas()).toEqual([]);
  });

  it('lista por estado, origen, texto y página', async () => {
    const { id } = (await crear().expect(201)).body;
    const listar = async (query: string) =>
      (await http.get(`${ruta}?${query}`).set('Authorization', adminA)).body;

    expect((await listar('')).meta).toEqual({
      total: 1,
      page: 1,
      limit: 20,
      totalPages: 1,
    });
    const texto =
      ruta === '/clientes' ? [CEDULA.slice(2), 'juan'] : ['p-1', 'servi'];
    for (const q of texto) {
      expect((await listar(`q=${q}`)).data).toHaveLength(1);
    }
    expect((await listar('q=%25')).data).toEqual([]);
    expect((await listar('origen=API')).data).toEqual([]);
    expect((await listar('page=2&limit=1')).data).toEqual([]);
    await http.delete(`${ruta}/${id}`).set('Authorization', adminA);
    expect((await listar('')).data).toEqual([]);
    expect((await listar('estado=INACTIVO')).data).toHaveLength(1);
    for (const query of ['limit=101', 'page=0', 'estado=X']) {
      await http
        .get(`${ruta}?${query}`)
        .set('Authorization', adminA)
        .expect(400);
    }
  });
});

describe('validaciones de cada recurso', () => {
  let db: TestDatabase;
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  const admin = token(UserRole.ADMIN, A);
  const post = (ruta: string, body: object) =>
    http.post(ruta).set('Authorization', admin).send(body);

  beforeAll(async () => {
    db = await connectTestDatabase();
    ({ app, http } = await crearAppCatalogo(db));
    await db.query('TRUNCATE tenants CASCADE');
    await db.query(`INSERT INTO tenants (id, nombre) VALUES ('${A}', 'A')`);
  });

  afterAll(async () => {
    // Cierra también el pool: Nest llama a onModuleDestroy del DatabaseService
    await app.close();
  });

  it.each([
    { tipoIdentificacion: '07', identificacion: '9999999999999' },
    { identificacion: '1710034060' },
    { identificacion: '   ' },
    { razonSocial: ' ' },
  ])('rechaza el cliente %j', async (cambios) => {
    await post('/clientes', { ...cliente, ...cambios }).expect(400);
    expect((await db.query('SELECT 1 FROM clientes')).rowCount).toBe(0);
  });

  it.each([
    ['/clientes', cliente],
    ['/productos', producto],
  ])('%s exige cada campo obligatorio', async (ruta, completo) => {
    for (const campo of Object.keys(completo)) {
      await post(ruta, { ...completo, [campo]: undefined }).expect(400);
      await post(ruta, { ...completo, [campo]: null }).expect(400);
    }
  });

  it.each([
    {
      ruta: '/clientes',
      alta: {
        ...cliente,
        direccion: 'Quito',
        email: 'j@test.com',
        telefono: '099',
      },
      opcionales: ['direccion', 'email', 'telefono'],
      obligatorios: ['razonSocial'],
    },
    {
      ruta: '/productos',
      alta: { ...producto, codigo: 'NULOS', codigoAuxiliar: 'AUX' },
      opcionales: ['codigoAuxiliar'],
      obligatorios: ['nombre', 'precio'],
    },
  ])(
    '$ruta: PATCH borra con null, conserva lo omitido y no admite null en lo obligatorio',
    async ({ ruta, alta, opcionales, obligatorios }) => {
      await db.query('TRUNCATE clientes, productos CASCADE');
      const { id } = (await post(ruta, alta).expect(201)).body;
      const patch = (body: object) =>
        http.patch(`${ruta}/${id}`).set('Authorization', admin).send(body);

      expect((await patch({}).expect(200)).body).toMatchObject(alta);
      for (const campo of obligatorios) {
        await patch({ [campo]: null }).expect(400);
      }
      for (const campo of opcionales) {
        const { body } = await patch({ [campo]: null }).expect(200);
        expect(body[campo]).toBeNull();
      }
      const final = await http.get(`${ruta}/${id}`).set('Authorization', admin);
      expect(final.body).toMatchObject({
        ...alta,
        ...Object.fromEntries(opcionales.map((c) => [c, null])),
      });
    },
  );

  it.each([
    ['/clientes', cliente, 'razonSocial', 300, true],
    ['/productos', producto, 'nombre', 300, true],
    ['/productos', producto, 'codigoAuxiliar', 25, true],
    ['/productos', producto, 'codigo', 25, false],
  ])(
    '%s: %#, %s admite hasta su máximo',
    async (ruta, base, campo, max, editable) => {
      await db.query('TRUNCATE clientes, productos CASCADE');
      await post(ruta, { ...base, [campo]: 'x'.repeat(max + 1) }).expect(400);
      const res = await post(ruta, {
        ...base,
        [campo]: 'x'.repeat(max),
      }).expect(201);
      if (editable) {
        await http
          .patch(`${ruta}/${res.body.id}`)
          .set('Authorization', admin)
          .send({ [campo]: 'y'.repeat(max + 1) })
          .expect(400);
      }
    },
  );

  it('recorta la identificación y vacía los opcionales', async () => {
    const res = await post('/clientes', {
      ...cliente,
      identificacion: ` ${CEDULA} `,
      email: ' ',
    }).expect(201);
    expect(res.body).toMatchObject({
      identificacion: CEDULA,
      direccion: null,
      email: null,
      telefono: null,
    });
  });

  it('devuelve precio numérico, recorta códigos y admite IVA vacío', async () => {
    const res = await post('/productos', {
      ...producto,
      codigo: '  C-9 ',
      precio: 1.234567,
    }).expect(201);
    expect(res.body).toMatchObject({
      codigo: 'C-9',
      precio: 1.234567,
      codigoAuxiliar: null,
      codigoPorcentajeIva: null,
    });
  });

  it.each([{ precio: -1 }, { precio: '1' }, { codigo: 'x'.repeat(26) }])(
    'rechaza el producto %j',
    async (cambios) => {
      await post('/productos', { ...producto, ...cambios }).expect(400);
    },
  );

  it('la base impide un cliente consumidor final', async () => {
    await expect(
      db.query(
        `INSERT INTO clientes (tenant_id, tipo_identificacion, identificacion, razon_social)
         VALUES ('${A}', '07', '9999999999999', 'CF')`,
      ),
    ).rejects.toMatchObject({
      constraint: 'clientes_tipo_identificacion_check',
    });
  });
});
