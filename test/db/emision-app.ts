import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { getQueueToken } from '@nestjs/bullmq';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AllExceptionsFilter } from '../../src/common/filters/http-exception.filter';
import { GLOBAL_GUARDS } from '../../src/common/guards/global-guards';
import { EventOwnerService } from '../../src/common/events/event-owner.service';
import { DatabaseService } from '../../src/database';
import { AuthService } from '../../src/modules/auth/auth.service';
import { UserRole, type JwtPayload } from '../../src/modules/auth/dto/auth.dto';
import { JwtStrategy } from '../../src/modules/auth/strategies/jwt.strategy';
import { EmisoresService } from '../../src/modules/emisores/emisores.service';
import { EmisoresRepository } from '../../src/modules/emisores/emisores.repository';
import { PuntosEmisionRepository } from '../../src/modules/puntos-emision/puntos-emision.repository';
import { EmisionCacheService } from '../../src/common/cache/emision-cache.service';
import { EmisorDeTenantService } from '../../src/modules/sri/services/emisor-de-tenant.service';
import { ApiKeysService } from '../../src/modules/integraciones/api-keys.service';
// El índice va primero: SriBaseService lo importa y hay un ciclo
import {
  CatalogoValidatorService,
  ClaveAccesoService,
  FacturaService,
  GuiaRemisionService,
  IdentificacionValidatorService,
  NotaCreditoService,
  NotaDebitoService,
  RetencionService,
  RideService,
  SriBaseService,
  SriSoapClient,
  XmlBuilderService,
  XmlSignerService,
} from '../../src/modules/sri/services';
import type { SriOperationResult } from '../../src/modules/sri/interfaces';
import { ReferenciaExternaService } from '../../src/modules/sri/referencias/referencia-externa.service';
import { ReferenciasRepository } from '../../src/modules/sri/referencias/referencias.repository';
import { AnulacionesRepository } from '../../src/modules/sri/anulaciones.repository';
import { SriEmisionProcessor } from '../../src/modules/sri/processors/sri-emision.processor';
import { SriRepositoryService } from '../../src/modules/sri/services/sri-repository.service';
import { XmlStorageService } from '../../src/modules/sri/services/xml-storage.service';
import { SriController } from '../../src/modules/sri/sri.controller';
import { SriService } from '../../src/modules/sri/sri.service';
import { VinculoCatalogoService } from '../../src/modules/vinculos/vinculo-catalogo.service';
import { token } from './catalogo-app';
import type { TestDatabase } from './connect';

export const TENANT = '00000000-0000-0000-0000-00000000000a';
export const RUC = '0924383631001';
export const EMISOR = '00000000-0000-0000-0000-000000000011';
export const CEDULA = '1710034065';

/** Un tenant con emisor, certificado ficticio y punto de emisión 001-001. */
export async function sembrarEmisor(db: TestDatabase) {
  await db.query(
    'TRUNCATE tenants, emisores, comprobantes, anulacion_solicitudes CASCADE',
  );
  await db.query(
    `INSERT INTO tenants (id, nombre) VALUES ('${TENANT}', 'A');
     INSERT INTO emisores (id, tenant_id, ruc, razon_social, direccion_matriz,
        certificado_nombre, certificado_password_encrypted, certificado_p12)
       VALUES ('${EMISOR}', '${TENANT}', '${RUC}', 'E', 'Q', 'c.p12', 'x', '\\x00');
     INSERT INTO establecimientos (id, emisor_id, codigo, direccion)
       VALUES ('00000000-0000-0000-0000-000000000021', '${EMISOR}', '001', 'Q');
     INSERT INTO puntos_emision (establecimiento_id, codigo)
       VALUES ('00000000-0000-0000-0000-000000000021', '001');`,
  );
}

const emisor = {
  ruc: RUC,
  razonSocial: 'E',
  dirMatriz: 'Quito',
  establecimiento: '001',
  puntoEmision: '001',
  obligadoContabilidad: 'SI',
};
const comprador = {
  tipoIdentificacion: '05',
  identificacion: CEDULA,
  razonSocial: 'Juan Pérez',
  email: 'juan@test.com',
};
const iva = {
  codigo: '2',
  codigoPorcentaje: '4',
  tarifa: 15,
  baseImponible: 10,
  valor: 1.5,
};
const linea = {
  codigoPrincipal: 'P-1',
  codigoAuxiliar: 'AUX',
  descripcion: 'Servicio',
  cantidad: 1,
  precioUnitario: 10,
  descuento: 0,
  impuestos: [iva],
};
const modificado = {
  codDocModificado: '01',
  numDocModificado: '001-001-000000001',
  fechaEmisionDocSustento: '01/02/2026',
};

export const cuerpos = {
  factura: {
    fechaEmision: '07/02/2026',
    emisor,
    comprador,
    detalles: [linea],
    pagos: [{ formaPago: '01', total: 11.5 }],
  },
  'nota-credito': {
    fechaEmision: '07/02/2026',
    emisor,
    comprador,
    ...modificado,
    motivo: 'Devolución',
    detalles: [linea],
  },
  'nota-debito': {
    fechaEmision: '07/02/2026',
    emisor,
    comprador,
    ...modificado,
    motivos: [{ razon: 'Interés', valor: 10 }],
    impuestos: [iva],
  },
  retencion: {
    fechaEmision: '07/02/2026',
    periodoFiscal: '02/2026',
    emisor,
    sujetoRetenido: {
      tipoIdentificacion: '05',
      identificacion: CEDULA,
      razonSocial: 'Juan Pérez',
    },
    impuestos: [
      {
        codigo: '1',
        codigoRetencion: '303',
        baseImponible: 10,
        porcentajeRetener: 10,
        valorRetenido: 1,
        codDocSustento: '01',
        numDocSustento: '001-001-000000001',
        fechaEmisionDocSustento: '01/02/2026',
        totalSinImpuestos: 10,
        importeTotal: 11.5,
        impuestosDocSustento: [
          {
            codImpuestoDocSustento: '2',
            codigoPorcentaje: '4',
            baseImponible: 10,
            tarifa: 15,
            valorImpuesto: 1.5,
          },
        ],
      },
    ],
  },
  'guia-remision': {
    fechaIniTransporte: '07/02/2026',
    fechaFinTransporte: '08/02/2026',
    emisor,
    dirPartida: 'Quito',
    rucTransportista: RUC,
    tipoIdentificacionTransportista: '04',
    razonSocialTransportista: 'T',
    placa: 'ABC-1234',
    destinatarios: [
      {
        tipoIdentificacionDestinatario: '05',
        identificacionDestinatario: CEDULA,
        razonSocialDestinatario: 'Juan',
        dirDestinatario: 'Quito',
        motivoTraslado: 'Venta',
        detalles: [{ codigoInterno: 'P-1', descripcion: 'x', cantidad: 1 }],
      },
    ],
  },
};
export type TipoEmitido = keyof typeof cuerpos;

/** Respuesta del SRI simulada: nunca se le contacta. */
export const autorizado = (
  _xml: string,
  claveAcceso: string,
): Promise<SriOperationResult> =>
  Promise.resolve({
    success: true,
    claveAcceso,
    estado: 'AUTORIZADO',
    fechaAutorizacion: '2026-02-07T10:00:00-05:00',
    numeroAutorizacion: claveAcceso,
    xmlAutorizado: '<x/>',
    mensajes: [],
  });
export const conEstado =
  (estado: string) =>
  (_xml: string, claveAcceso: string): Promise<SriOperationResult> =>
    Promise.resolve({ success: false, claveAcceso, estado, mensajes: [] });

export async function crearAppEmision(db: TestDatabase) {
  const sri = {
    enviarYAutorizar: jest.fn(autorizado),
    autorizarComprobante: jest.fn(),
  };
  const firma = { signXmlForEmisor: jest.fn().mockResolvedValue('<f/>') };
  const cola = { add: jest.fn().mockResolvedValue({ id: 'job-1' }) };
  const entorno: Record<string, string> = {};
  const valido = () => Promise.resolve({ valid: true, errors: [] });
  const module = await Test.createTestingModule({
    imports: [
      PassportModule,
      // Sin límite de peticiones: factura admite 10 por minuto
      ThrottlerModule.forRoot({
        throttlers: [{ ttl: 60000, limit: 10000 }],
        skipIf: () => true,
      }),
    ],
    controllers: [SriController],
    providers: [
      ...GLOBAL_GUARDS,
      JwtStrategy,
      {
        provide: ConfigService,
        useValue: {
          get: (key: string, porDefecto?: unknown) =>
            key === 'jwt.secret' ? 'secreto' : (entorno[key] ?? porDefecto),
        },
      },
      {
        provide: AuthService,
        useValue: { validatePayload: (p: JwtPayload) => Promise.resolve(p) },
      },
      {
        provide: ApiKeysService,
        useValue: {
          authenticate: (key: string) =>
            Promise.resolve({
              sub: key,
              email: '',
              rol: UserRole.USER,
              tenantId: TENANT,
              apiKey: { id: key, ambiente: key.slice(-1) },
            }),
        },
      },
      {
        provide: EmisoresService,
        useValue: {
          validateRucAccess: () => Promise.resolve({ id: EMISOR }),
          findByTenantId: () => Promise.resolve([{ id: EMISOR }]),
        },
      },
      { provide: DatabaseService, useValue: db },
      {
        provide: CACHE_MANAGER,
        useValue: { get: () => undefined, set: () => undefined },
      },
      { provide: getQueueToken('sri-emision'), useValue: cola },
      { provide: EventEmitter2, useValue: new EventEmitter2() },
      { provide: SriSoapClient, useValue: sri },
      { provide: XmlSignerService, useValue: firma },
      {
        provide: XmlStorageService,
        useValue: {
          saveAllXmls: () => ({ firmadoPath: 'f.xml' }),
          saveXml: () => 'a.xml',
          readXml: () => '<x/>',
        },
      },
      {
        provide: CatalogoValidatorService,
        useValue: {
          validateImpuestos: valido,
          validateRetenciones: valido,
          validateTipoIdentificacion: valido,
          validateFormasPago: valido,
          validateDocumentoSustento: valido,
        },
      },
      { provide: RideService, useValue: {} },
      { provide: EventOwnerService, useValue: {} },
      EmisorDeTenantService,
      EmisoresRepository,
      PuntosEmisionRepository,
      EmisionCacheService,
      AnulacionesRepository,
      ClaveAccesoService,
      XmlBuilderService,
      IdentificacionValidatorService,
      SriBaseService,
      SriRepositoryService,
      FacturaService,
      NotaCreditoService,
      NotaDebitoService,
      RetencionService,
      GuiaRemisionService,
      SriService,
      SriEmisionProcessor,
      VinculoCatalogoService,
      ReferenciaExternaService,
      ReferenciasRepository,
    ],
  }).compile();
  const app: INestApplication = module.createNestApplication({
    logger: false,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.listen(0, '127.0.0.1');
  const http = request(app.getHttpServer() as App);

  const admin = token(UserRole.ADMIN, TENANT);
  /** Emite con JWT o, con `apiKey`, con una key del ambiente indicado. */
  const emitir = (
    tipo: TipoEmitido,
    extra: object = {},
    apiKey?: '1' | '2',
  ) => {
    const peticion = http.post(`/sri/emitir/${tipo}`);
    return (
      apiKey
        ? peticion.set('X-API-Key', `sk-${apiKey}`)
        : peticion.set('Authorization', admin)
    ).send({ ambiente: '2', ...cuerpos[tipo], ...extra });
  };

  return {
    app,
    http,
    admin,
    emitir,
    sri,
    firma,
    cola,
    entorno,
    service: module.get(SriService),
    processor: module.get(SriEmisionProcessor),
    vinculos: module.get(VinculoCatalogoService),
  };
}
export type AppEmision = Awaited<ReturnType<typeof crearAppEmision>>;
