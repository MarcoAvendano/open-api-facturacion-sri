import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import type { App } from 'supertest/types';
import { EncryptionService } from '../../common/services/encryption.service';
import { UserRole, type JwtPayload } from '../auth/dto/auth.dto';
import { RolesGuard } from '../auth/guards/roles.guard';
import { CertificateController } from '../certificate/certificate.controller';
import { CertificateService } from '../certificate/certificate.service';
import { ApiKeysService } from '../integraciones/api-keys.service';
import { ApiKeyGuard } from '../integraciones/guards/api-key.guard';
import { PuntosEmisionController } from '../puntos-emision/puntos-emision.controller';
import { PuntosEmisionService } from '../puntos-emision/puntos-emision.service';
import { SecuencialesController } from '../puntos-emision/secuenciales.controller';
import { XmlSignerService } from '../sri/services/xml-signer.service';
import { EmisoresController } from './emisores.controller';
import { EmisoresRepository } from './emisores.repository';
import { EmisoresService } from './emisores.service';

const ID = '3f0c8e52-5b0a-4b7e-9d53-0c6f0f1f7a11';
type Metodo = 'get' | 'post' | 'put' | 'patch' | 'delete';

const SOLO_ADMIN: [Metodo, string][] = [
  ['post', '/emisores'],
  ['put', `/emisores/${ID}`],
  ['delete', `/emisores/${ID}`],
  ['put', `/emisores/${ID}/logo`],
  ['delete', `/emisores/${ID}/logo`],
  ['post', `/emisores/puntos-emision/${ID}`],
  ['put', `/emisores/puntos-emision/${ID}/${ID}`],
  ['delete', `/emisores/puntos-emision/${ID}/${ID}`],
  ['patch', `/emisores/secuenciales/${ID}/${ID}/01`],
  ['delete', '/certificates/delete-cert/a.p12'],
  ['post', '/certificates/upload-cert'],
];

const ABIERTAS: [Metodo, string][] = [
  ['get', '/emisores'],
  ['get', `/emisores/${ID}`],
  ['get', `/emisores/${ID}/logo`],
  ['get', `/emisores/puntos-emision/${ID}`],
  ['get', `/emisores/puntos-emision/${ID}/${ID}`],
  ['get', `/emisores/secuenciales/${ID}`],
  ['get', `/emisores/secuenciales/${ID}/${ID}`],
  ['get', '/certificates/list-certs'],
  ['get', '/certificates/cert-info/a.p12'],
  ['post', '/certificates/validate-cert/a.p12'],
];

describe('Permisos de emisor, puntos, secuenciales y certificado (HTTP)', () => {
  const llamadas = jest.fn();
  /** Cualquier método del servicio deja constancia y responde vacío. */
  const doble = () =>
    new Proxy(
      {},
      {
        get: (_, nombre) =>
          typeof nombre !== 'string' || nombre === 'then'
            ? undefined
            : (...args: unknown[]) => {
                llamadas(nombre, ...args);
                return {};
              },
      },
    );
  const users: Record<string, JwtPayload> = Object.fromEntries(
    Object.values(UserRole).map((rol) => [
      rol,
      { sub: 'u', email: 'u@t.com', rol, tenantId: 't' },
    ]),
  );
  const dir = mkdtempSync(join(tmpdir(), 'roles-'));
  const env = process.env.CERTS_DIR;
  let app: INestApplication;

  beforeAll(async () => {
    process.env.CERTS_DIR = dir;
    const module = await Test.createTestingModule({
      controllers: [
        EmisoresController,
        PuntosEmisionController,
        SecuencialesController,
        CertificateController,
      ],
      providers: [
        ...[
          EmisoresService,
          EmisoresRepository,
          PuntosEmisionService,
          CertificateService,
          EncryptionService,
          XmlSignerService,
          EventEmitter2,
        ].map((provide) => ({ provide, useValue: doble() })),
        {
          provide: ApiKeysService,
          useValue: {
            authenticate: () =>
              Promise.resolve({
                ...users.USER,
                apiKey: { id: 'k', ambiente: '1' },
              }),
          },
        },
        { provide: APP_GUARD, useClass: ApiKeyGuard },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use(
      (
        req: { headers: Record<string, string>; user?: JwtPayload },
        _res: unknown,
        next: () => void,
      ) => {
        req.user = users[req.headers['x-rol']];
        next();
      },
    );
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
    process.env.CERTS_DIR = env;
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => llamadas.mockClear());

  const pedir = (metodo: Metodo, ruta: string) =>
    request(app.getHttpServer() as App)[metodo](ruta);
  const mensaje = (res: request.Response) =>
    (res.body as { message?: string }).message;

  describe.each(SOLO_ADMIN)('%s %s', (metodo, ruta) => {
    it('rechaza a USER sin llamar a nada', async () => {
      const res = await pedir(metodo, ruta).set('x-rol', 'USER').expect(403);
      expect(mensaje(res)).toBe(
        'Se requiere uno de los siguientes roles: ADMIN, SUPERADMIN',
      );
      expect(llamadas).not.toHaveBeenCalled();
    });

    it('rechaza una API key sin llamar a nada', async () => {
      const res = await pedir(metodo, ruta)
        .set('x-api-key', 'sk_test_x')
        .expect(403);
      expect(mensaje(res)).toBe('Esta ruta no admite API keys');
      expect(llamadas).not.toHaveBeenCalled();
    });

    it.each(['ADMIN', 'SUPERADMIN'])('admite a %s', async (rol) => {
      const res = await pedir(metodo, ruta).set('x-rol', rol);
      expect(res.status).not.toBe(403);
    });
  });

  it('una API key no descarga el logo', async () => {
    await pedir('get', `/emisores/${ID}/logo`)
      .set('x-api-key', 'sk_test_x')
      .expect(403);
    expect(llamadas).not.toHaveBeenCalled();
  });

  it.each(ABIERTAS)('USER conserva %s %s', async (metodo, ruta) => {
    const res = await pedir(metodo, ruta).set('x-rol', 'USER');
    expect(res.status).not.toBe(403);
  });
});
