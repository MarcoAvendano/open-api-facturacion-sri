import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { EventOwnerService } from '../../common/events/event-owner.service';
import { UserRole, type JwtPayload } from '../auth/dto/auth.dto';
import { EmisoresService } from '../emisores/emisores.service';
import { Ambiente } from './constants';
import { RideService } from './services/ride.service';
import { SriController } from './sri.controller';
import { EmisorDeTenantService } from './services/emisor-de-tenant.service';
import { SriService } from './sri.service';

const RUC = '1790000000001';
const jwt = (rol: UserRole): JwtPayload => ({
  sub: 'u',
  email: 'u@t.com',
  rol,
  tenantId: 't',
});
const key = (ambiente: Ambiente): JwtPayload => ({
  ...jwt(UserRole.USER),
  apiKey: { id: 'k', ambiente },
});
const USERS: Record<string, JwtPayload> = {
  root: jwt(UserRole.SUPERADMIN),
  admin: jwt(UserRole.ADMIN),
  user: jwt(UserRole.USER),
  test: key(Ambiente.PRUEBAS),
  live: key(Ambiente.PRODUCCION),
};
/** Las tres ramas del listado: sin restricción, por emisores del tenant y por RUC. */
const RAMAS = ['root', 'admin', `admin&rucEmisor=${RUC}`];

describe('GET /sri/comprobantes?ambiente', () => {
  const listarComprobantes = jest.fn().mockResolvedValue({ data: [] });
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [SriController],
      providers: [
        { provide: EmisorDeTenantService, useValue: {} },
        { provide: SriService, useValue: { listarComprobantes } },
        {
          provide: EmisoresService,
          useValue: {
            validateRucAccess: () => Promise.resolve({}),
            findByTenantId: () => Promise.resolve([{ id: 'e' }]),
          },
        },
        { provide: ConfigService, useValue: {} },
        { provide: RideService, useValue: {} },
        { provide: EventOwnerService, useValue: {} },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use(
      (
        req: { headers: Record<string, string>; user?: JwtPayload },
        _res: unknown,
        next: () => void,
      ) => {
        req.user = USERS[req.headers['x-user']];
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

  afterAll(() => app.close());
  beforeEach(() => listarComprobantes.mockClear());

  const listar = (who: string, query = '') => {
    const [user, extra] = who.split('&');
    return request(app.getHttpServer() as App)
      .get(`/sri/comprobantes?${extra ?? ''}${query}`)
      .set('x-user', user);
  };
  const filtro = () =>
    (listarComprobantes.mock.calls[0] as [{ ambiente?: string }])[0].ambiente;

  it.each(RAMAS)('%s filtra por el ambiente pedido', async (who) => {
    await listar(who, '&ambiente=2').expect(200);
    expect(filtro()).toBe('2');
  });

  it.each(RAMAS)('%s sin el filtro no restringe el ambiente', async (who) => {
    await listar(who).expect(200);
    expect(filtro()).toBeUndefined();
  });

  it('USER también puede filtrar', async () => {
    await listar('user', '&ambiente=1').expect(200);
    expect(filtro()).toBe('1');
  });

  it.each([
    ['test', '1', '2'],
    ['live', '2', '1'],
  ])(
    'la key %s usa su ambiente y recibe 403 con el otro',
    async (who, propio, otro) => {
      for (const query of ['', `&ambiente=${propio}`]) {
        listarComprobantes.mockClear();
        await listar(who, query).expect(200);
        expect(filtro()).toBe(propio);
      }
      listarComprobantes.mockClear();
      for (const extra of ['', `rucEmisor=${RUC}`]) {
        const res = await listar(`${who}&${extra}`, `&ambiente=${otro}`).expect(
          403,
        );
        expect((res.body as { message: string }).message).toBe(
          'La API key no tiene acceso a este ambiente',
        );
      }
      expect(listarComprobantes).not.toHaveBeenCalled();
    },
  );

  it.each(['3', '', 'pruebas'])('ambiente=%s responde 400', async (valor) => {
    await listar('root', `&ambiente=${valor}`).expect(400);
    expect(listarComprobantes).not.toHaveBeenCalled();
  });
});
