import { INestApplication, ValidationPipe, type Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AllExceptionsFilter } from '../../src/common/filters/http-exception.filter';
import { GLOBAL_GUARDS } from '../../src/common/guards/global-guards';
import { DatabaseService } from '../../src/database';
import { AuthService } from '../../src/modules/auth/auth.service';
import { UserRole, type JwtPayload } from '../../src/modules/auth/dto/auth.dto';
import { JwtStrategy } from '../../src/modules/auth/strategies/jwt.strategy';
import { ClientesController } from '../../src/modules/clientes/clientes.controller';
import { ClientesRepository } from '../../src/modules/clientes/clientes.repository';
import { ClientesService } from '../../src/modules/clientes/clientes.service';
import { ApiKeysService } from '../../src/modules/integraciones/api-keys.service';
import { ProductosController } from '../../src/modules/productos/productos.controller';
import { ProductosRepository } from '../../src/modules/productos/productos.repository';
import { ProductosService } from '../../src/modules/productos/productos.service';
import { IdentificacionValidatorService } from '../../src/modules/sri/services/identificacion-validator.service';

/** Los endpoints del catálogo con los guards, el pipe y el filtro reales. */
export async function crearAppCatalogo(db: DatabaseService) {
  const module = await Test.createTestingModule({
    imports: [
      PassportModule,
      ThrottlerModule.forRoot([{ ttl: 60000, limit: 10000 }]),
    ],
    controllers: [ClientesController, ProductosController] as Type[],
    providers: [
      ...GLOBAL_GUARDS,
      JwtStrategy,
      { provide: ConfigService, useValue: { get: () => 'secreto' } },
      {
        provide: AuthService,
        useValue: { validatePayload: (p: JwtPayload) => Promise.resolve(p) },
      },
      {
        provide: ApiKeysService,
        useValue: {
          authenticate: () =>
            Promise.resolve({
              sub: 'key-1',
              email: '',
              rol: UserRole.USER,
              tenantId: '00000000-0000-0000-0000-00000000000a',
              apiKey: { id: 'key-1', ambiente: '2' },
            }),
        },
      },
      { provide: DatabaseService, useValue: db },
      ClientesRepository,
      ClientesService,
      ProductosRepository,
      ProductosService,
      IdentificacionValidatorService,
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
  return { app, http: request(app.getHttpServer() as App) };
}

export const token = (rol: UserRole, tenantId?: string) =>
  `Bearer ${new JwtService({ secret: 'secreto' }).sign({
    sub: '00000000-0000-0000-0000-000000000009',
    email: 'u@test.com',
    rol,
    tenantId,
    type: 'access',
  })}`;
