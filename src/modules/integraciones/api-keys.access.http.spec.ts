import {
  BadRequestException,
  INestApplication,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types';
import { GLOBAL_GUARDS } from '../../common/guards/global-guards';
import { EventOwnerService } from '../../common/events/event-owner.service';
import { AuthService } from '../auth/auth.service';
import { UserRole, type JwtPayload } from '../auth/dto/auth.dto';
import { JwtStrategy } from '../auth/strategies/jwt.strategy';
import { EmisoresController } from '../emisores/emisores.controller';
import { EmisoresService } from '../emisores/emisores.service';
import { CatalogosController } from '../sri/catalogos.controller';
import { CatalogoValidatorService } from '../sri/services/catalogo-validator.service';
import { RideService } from '../sri/services/ride.service';
import { SriController } from '../sri/sri.controller';
import { EmisorDeTenantService } from '../sri/services/emisor-de-tenant.service';
import { SriService } from '../sri/sri.service';
import { WebhooksController } from '../webhooks/webhooks.controller';
import { WebhooksService } from '../webhooks/webhooks.service';
import { ApiKeysController } from './api-keys.controller';
import { ApiKeysService } from './api-keys.service';

const RUC = '1790000000001';
const ID = '3f0c8e52-5b0a-4b7e-9d53-0c6f0f1f7a11';
const clave = (ambiente: string) =>
  `0702202601${RUC}${ambiente}${'1'.repeat(25)}`;

const EMISIONES = [
  ['/sri/emitir/factura', 'emitirFactura'],
  ['/sri/emitir/nota-credito', 'emitirNotaCredito'],
  ['/sri/emitir/nota-debito', 'emitirNotaDebito'],
  ['/sri/emitir/retencion', 'emitirRetencion'],
  ['/sri/emitir/guia-remision', 'emitirGuiaRemision'],
  ['/sri/preview/factura', 'generarXmlPreview'],
] as const;

type Metodo = 'get' | 'post' | 'patch' | 'put' | 'delete';

const RUTAS_CLAVE: [Metodo, (c: string) => string, number][] = [
  ['get', (c) => `/sri/autorizar/${c}`, 200],
  ['get', (c) => `/sri/comprobantes/${c}`, 200],
  ['get', (c) => `/sri/comprobantes/${c}/xml`, 200],
  ['get', (c) => `/sri/comprobantes/${c}/ride`, 200],
  ['get', (c) => `/sri/verificar/${c}`, 200],
  ['patch', (c) => `/sri/comprobantes/${c}/anular`, 200],
  ['post', (c) => `/sri/comprobantes/${c}/reintentar`, 200],
  ['post', (c) => `/sri/comprobantes/${c}/sincronizar`, 200],
  ['post', (c) => `/sri/comprobantes/${c}/solicitud-anulacion`, 201],
];

const CERRADAS: [Metodo, string][] = [
  ['post', '/sri/sincronizar'],
  ['post', '/sri/comprobantes/anulacion-masiva'],
  ['post', '/sri/debug/factura-firmada'],
  ['post', '/emisores'],
  ['put', `/emisores/${ID}`],
  ['delete', `/emisores/${ID}`],
  ['get', '/integraciones/api-keys'],
  ['post', '/integraciones/api-keys'],
  ['delete', `/integraciones/api-keys/${ID}`],
  ['get', '/webhooks'],
  ['post', '/webhooks'],
];

describe('Acceso con API key (HTTP, guards globales)', () => {
  const mocks = (...nombres: string[]) =>
    Object.fromEntries(nombres.map((n) => [n, jest.fn()])) as Record<
      string,
      jest.Mock
    >;
  const sri = mocks(
    ...EMISIONES.map(([, metodo]) => metodo),
    'validarXml',
    'listarComprobantes',
    'obtenerComprobante',
    'obtenerXmlAutorizado',
    'consultarAutorizacion',
    'verificarEnSri',
    'anularComprobante',
    'reintentarComprobante',
    'sincronizarComprobante',
    'crearSolicitudAnulacion',
    'responderSolicitudAnulacion',
    'consultarSolicitudAnulacion',
    'sincronizarConSri',
    'anularMasivamente',
  );
  const emisores = mocks(
    'validateRucAccess',
    'findByTenantId',
    'findAll',
    'findAllByTenant',
    'findOneSecured',
    'create',
    'update',
    'delete',
  );
  const catalogos = mocks(
    'getTarifasVigentes',
    'getRetencionesPorTipo',
    'getFormasPago',
    'getTiposIdentificacion',
    'getDocumentosSustento',
    'getMotivosTraslado',
  );
  const apiKeys = mocks('authenticate', 'create', 'findAll', 'revoke');
  const webhooks = mocks('findAllByTenant', 'create');
  const jwtUser: JwtPayload = {
    sub: 'user-1',
    email: 'admin@test.com',
    rol: UserRole.ADMIN,
    tenantId: 'tenant-1',
    type: 'access',
  };
  const token = new JwtService({ secret: 'secreto' }).sign({ ...jwtUser });

  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let keyNumber = 0;

  /** Petición con la key de pruebas ('1') o de producción ('2'). */
  const conKey = (metodo: Metodo, url: string, ambiente = '1') =>
    http[metodo](url).set('X-API-Key', `sk-${ambiente}`);
  const conJwt = (metodo: Metodo, url: string) =>
    http[metodo](url).set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        PassportModule,
        ThrottlerModule.forRoot([{ ttl: 60000, limit: 1000 }]),
      ],
      controllers: [
        SriController,
        CatalogosController,
        EmisoresController,
        ApiKeysController,
        WebhooksController,
      ],
      providers: [
        { provide: EmisorDeTenantService, useValue: {} },
        ...GLOBAL_GUARDS,
        JwtStrategy,
        { provide: ConfigService, useValue: { get: () => 'secreto' } },
        {
          provide: AuthService,
          useValue: { validatePayload: (p: JwtPayload) => Promise.resolve(p) },
        },
        { provide: ApiKeysService, useValue: apiKeys },
        { provide: SriService, useValue: sri },
        { provide: EmisoresService, useValue: emisores },
        { provide: CatalogoValidatorService, useValue: catalogos },
        { provide: WebhooksService, useValue: webhooks },
        {
          provide: RideService,
          useValue: { generarRide: () => Promise.resolve(Buffer.from('pdf')) },
        },
        {
          provide: EventOwnerService,
          useValue: {
            resolve: () => Promise.resolve({ tenantId: 'tenant-1' }),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    http = request(app.getHttpServer() as App);
  });

  afterAll(() => app.close());

  beforeEach(() => {
    jest.resetAllMocks();
    // Una key distinta por prueba: el límite de peticiones se cuenta por key
    keyNumber++;
    apiKeys.authenticate.mockImplementation((key: string) => {
      const ambiente = /^sk-([12])$/.exec(key)?.[1];
      if (!ambiente) {
        return Promise.reject(new UnauthorizedException('API key inválida'));
      }
      const id = `key-${keyNumber}-${ambiente}`;
      return Promise.resolve({
        sub: id,
        email: '',
        rol: UserRole.USER,
        tenantId: 'tenant-1',
        apiKey: { id, ambiente },
      });
    });
    for (const grupo of [sri, emisores, webhooks]) {
      Object.values(grupo).forEach((m) => m.mockResolvedValue({}));
    }
    sri.obtenerXmlAutorizado.mockResolvedValue('<x/>');
    emisores.findByTenantId.mockResolvedValue([{ id: 'emisor-1' }]);
    webhooks.findAllByTenant.mockResolvedValue([]);
    Object.values(catalogos).forEach((m) => m.mockResolvedValue([]));
  });

  describe('autenticación', () => {
    it.each(['/catalogos/formas-pago', '/emisores', `/emisores/${ID}`])(
      'entra solo con la key a %s',
      async (url) => {
        await conKey('get', url).expect(200);
      },
    );

    it('valida un XML con la key', async () => {
      sri.validarXml.mockResolvedValue({ valido: true, errores: [] });
      await conKey('post', '/sri/validar')
        .attach('file', Buffer.from('<factura/>'), 'f.xml')
        .expect(200, { valido: true, errores: [] });
    });

    it.each(CERRADAS)('responde 403 a la key en %s %s', async (metodo, url) => {
      const res = await conKey(metodo, url).expect(403);
      expect(res.body).toMatchObject({
        message: 'Esta ruta no admite API keys',
      });
      for (const grupo of [sri, emisores, webhooks]) {
        Object.values(grupo).forEach((m) => expect(m).not.toHaveBeenCalled());
      }
      expect(apiKeys.create).not.toHaveBeenCalled();
      expect(apiKeys.findAll).not.toHaveBeenCalled();
      expect(apiKeys.revoke).not.toHaveBeenCalled();
    });

    it('responde 401 con la key y Authorization a la vez', async () => {
      await conKey('get', '/emisores')
        .set('Authorization', `Bearer ${token}`)
        .expect(401);
      expect(emisores.findAllByTenant).not.toHaveBeenCalled();
    });

    it.each(['', 'sk-otra', 'sk-1, sk-1'])(
      'responde 401 con la key "%s"',
      async (key) => {
        await http.get('/emisores').set('X-API-Key', key).expect(401);
        expect(emisores.findAllByTenant).not.toHaveBeenCalled();
      },
    );

    it('responde 401 sin credenciales', async () => {
      await http.get('/emisores').expect(401);
      expect(emisores.findAllByTenant).not.toHaveBeenCalled();
    });

    it('con JWT las rutas cerradas a las keys siguen abiertas', async () => {
      await conJwt('get', '/webhooks').expect(200);
      apiKeys.findAll.mockResolvedValue([]);
      await conJwt('get', '/integraciones/api-keys').expect(200, []);
      expect(apiKeys.authenticate).not.toHaveBeenCalled();
    });
  });

  describe('ambiente en la emisión', () => {
    /** Las emisiones por key lo dicen; la vista previa no emite. */
    const contexto = (metodo: string) =>
      metodo === 'generarXmlPreview' ? [] : [{ porApiKey: true }];

    it.each(EMISIONES)(
      '%s trata ambiente null como ausente',
      async (url, metodo) => {
        await conKey('post', url, '2')
          .send({ emisor: { ruc: RUC }, ambiente: null })
          .expect((res) => expect(res.status).toBeLessThan(300));
        expect(sri[metodo]).toHaveBeenLastCalledWith(
          { emisor: { ruc: RUC }, ambiente: '2' },
          ...contexto(metodo),
        );
      },
    );

    it.each(EMISIONES)('%s toma el de la key', async (url, metodo) => {
      for (const ambiente of ['1', '2']) {
        await conKey('post', url, ambiente)
          .send({ emisor: { ruc: RUC } })
          .expect((res) => expect(res.status).toBeLessThan(300));
        expect(sri[metodo]).toHaveBeenLastCalledWith(
          { emisor: { ruc: RUC }, ambiente },
          ...contexto(metodo),
        );
      }
      await conKey('post', url, '2')
        .send({ emisor: { ruc: RUC }, ambiente: '2' })
        .expect((res) => expect(res.status).toBeLessThan(300));
      expect(emisores.validateRucAccess).toHaveBeenCalledWith(
        RUC,
        expect.objectContaining({ tenantId: 'tenant-1' }),
      );
    });

    it.each(EMISIONES)('%s rechaza otro ambiente', async (url, metodo) => {
      await conKey('post', url, '1')
        .send({ emisor: { ruc: RUC }, ambiente: '2' })
        .expect(403);
      await conKey('post', url, '2')
        .send({ emisor: { ruc: RUC }, ambiente: '1' })
        .expect(403);
      expect(sri[metodo]).not.toHaveBeenCalled();
    });

    it.each(EMISIONES)(
      '%s con JWT toma el del emisor y respeta el explícito',
      async (url, metodo) => {
        emisores.validateRucAccess.mockResolvedValue({ ambiente: '2' });
        for (const [pedido, ambiente] of [
          [undefined, '2'],
          ['1', '1'],
        ]) {
          await conJwt('post', url)
            .send({ emisor: { ruc: RUC }, ambiente: pedido })
            .expect((res) => expect(res.status).toBeLessThan(300));
          expect(sri[metodo]).toHaveBeenLastCalledWith({
            emisor: { ruc: RUC },
            ambiente,
          });
        }
      },
    );
  });

  describe('rutas con clave de acceso', () => {
    it.each(RUTAS_CLAVE)('%s %#', async (metodo, url, ok) => {
      const pedir = (ambiente: string, ambienteKey?: string) =>
        (ambienteKey
          ? conKey(metodo, url(clave(ambiente)), ambienteKey)
          : conJwt(metodo, url(clave(ambiente)))
        ).send(metodo === 'get' ? undefined : {});
      await pedir('1', '1').expect(ok);
      await pedir('2', '2').expect(ok);
      jest.clearAllMocks();
      await pedir('2', '1').expect(403);
      await pedir('1', '2').expect(403);
      Object.values(sri).forEach((m) => expect(m).not.toHaveBeenCalled());
      await pedir('2').expect(ok);
      await pedir('1').expect(ok);
    });
  });

  describe('solicitudes de anulación', () => {
    const deAmbiente = (ambiente: string) =>
      sri.consultarSolicitudAnulacion.mockResolvedValue({
        comprobanteClaveAcceso: clave(ambiente),
      });
    const rutas: [Metodo, string][] = [
      ['get', `/sri/anulaciones/${ID}`],
      ['post', `/sri/anulaciones/${ID}/responder`],
    ];

    it.each(rutas)(
      '%s %s de otro ambiente responde como inexistente',
      async (metodo, url) => {
        sri.consultarSolicitudAnulacion.mockRejectedValue(
          new BadRequestException(`Solicitud ${ID} no encontrada`),
        );
        const inexistente = await conKey(metodo, url).send({}).expect(400);
        deAmbiente('2');
        const ajena = await conKey(metodo, url).send({}).expect(400);
        expect(ajena.body).toEqual(inexistente.body);
        expect(sri.responderSolicitudAnulacion).not.toHaveBeenCalled();

        await conKey(metodo, url, '2').send({}).expect(200);
        await conJwt(metodo, url).send({}).expect(200);
      },
    );
  });

  describe('listado', () => {
    it.each([
      ['', { emisorIds: ['emisor-1'] }],
      [`?rucEmisor=${RUC}`, { rucEmisor: RUC }],
    ])('"%s" se limita al ambiente de la key', async (query, filtro) => {
      await conKey('get', `/sri/comprobantes${query}`, '2').expect(200);
      expect(sri.listarComprobantes).toHaveBeenLastCalledWith({
        ...filtro,
        ambiente: '2',
      });
      await conJwt('get', `/sri/comprobantes${query}`).expect(200);
      const conUsuario = sri.listarComprobantes.mock.calls.at(-1) as object[];
      expect(conUsuario[0]).not.toHaveProperty('ambiente');
    });
  });

  describe('límite de peticiones', () => {
    it('cuenta por key, no por IP', async () => {
      const url = '/sri/emitir/factura';
      const body = { emisor: { ruc: RUC } };
      for (let i = 0; i < 10; i++) {
        await conKey('post', url, '1').send(body).expect(201);
      }
      await conKey('post', url, '1').send(body).expect(429);
      // Otra key y un JWT desde la misma IP tienen su propio cupo
      await conKey('post', url, '2').send(body).expect(201);
      await conJwt('post', url).send(body).expect(201);
    });
  });
});
