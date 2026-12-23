import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { HealthCheckError } from '@nestjs/terminus';
import request from 'supertest';
import type { App } from 'supertest/types';
import { UserRole, type JwtPayload } from '../auth/dto/auth.dto';
import { RolesGuard } from '../auth/guards/roles.guard';
import { DatabaseHealthIndicator } from '../status/database.health';
import { RedisHealthIndicator } from '../status/redis.health';
import { SriHealthIndicator } from '../status/sri.health';
import { AdminController } from './admin.controller';
import { AdminRepository } from './admin.repository';

describe('AdminController (HTTP)', () => {
  const repository = { count: jest.fn() };
  const [db, redis, sri] = [0, 1, 2].map(() => ({ isHealthy: jest.fn() }));
  const user = {} as JwtPayload;
  let app: INestApplication;
  let http: ReturnType<typeof request>;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [
        { provide: AdminRepository, useValue: repository },
        { provide: DatabaseHealthIndicator, useValue: db },
        { provide: RedisHealthIndicator, useValue: redis },
        { provide: SriHealthIndicator, useValue: sri },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use((req: { user: JwtPayload }, _res: unknown, next: () => void) => {
      req.user = user;
      next();
    });
    await app.init();
    http = request(app.getHttpServer() as App);
  });

  beforeEach(() => {
    jest.resetAllMocks();
    user.rol = UserRole.SUPERADMIN;
    for (const indicator of [db, redis, sri]) {
      indicator.isHealthy.mockResolvedValue({});
    }
  });
  afterAll(() => app.close());

  it('devuelve los conteos', async () => {
    repository.count.mockResolvedValue({ usuarios: { total: 1, activos: 1 } });
    await http
      .get('/admin/resumen')
      .expect(200, { usuarios: { total: 1, activos: 1 } });
  });

  it('indica qué dependencia falla sin exponer el motivo', async () => {
    await http
      .get('/admin/salud')
      .expect(200, { baseDeDatos: true, redis: true, sri: true });
    sri.isHealthy.mockRejectedValue(
      new HealthCheckError('fallo', { sri: { message: '10.0.0.1' } }),
    );
    await http
      .get('/admin/salud')
      .expect(200, { baseDeDatos: true, redis: true, sri: false });
  });

  it('no se queda esperando a una dependencia que no contesta', async () => {
    redis.isHealthy.mockReturnValue(new Promise(() => {}));
    await http
      .get('/admin/salud')
      .expect(200, { baseDeDatos: true, redis: false, sri: true });
  }, 10_000);

  it.each([UserRole.ADMIN, UserRole.USER])('un %s no accede', async (rol) => {
    user.rol = rol;
    await http.get('/admin/resumen').expect(403);
    await http.get('/admin/salud').expect(403);
    expect(repository.count).not.toHaveBeenCalled();
    expect(db.isHealthy).not.toHaveBeenCalled();
  });
});
