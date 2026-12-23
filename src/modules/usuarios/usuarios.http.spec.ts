import { INestApplication, ValidationPipe } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { UserRole, type JwtPayload } from '../auth/dto/auth.dto';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  InvitacionesController,
  InvitacionesPublicasController,
} from './invitaciones.controller';
import { InvitacionesService } from './invitaciones.service';
import { UsuariosController } from './usuarios.controller';
import { UsuariosService } from './usuarios.service';

const ID = '3f0c8e52-5b0a-4b7e-9d53-0c6f0f1f7a11';
const TOKEN = 'a'.repeat(43);

describe('Usuarios e invitaciones (HTTP)', () => {
  const usuarios = { findAll: jest.fn(), update: jest.fn() };
  const invitaciones = {
    create: jest.fn(),
    findPending: jest.fn(),
    renew: jest.fn(),
    cancel: jest.fn(),
    inspect: jest.fn(),
    accept: jest.fn(),
  };
  const user = { sub: 'super-1', rol: UserRole.SUPERADMIN } as JwtPayload;
  let app: INestApplication;
  let http: ReturnType<typeof request>;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [
        UsuariosController,
        InvitacionesController,
        InvitacionesPublicasController,
      ],
      providers: [
        { provide: UsuariosService, useValue: usuarios },
        { provide: InvitacionesService, useValue: invitaciones },
        { provide: APP_GUARD, useClass: RolesGuard },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use((req: { user: JwtPayload }, _res: unknown, next: () => void) => {
      req.user = user;
      next();
    });
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
    http = request(app.getHttpServer() as App);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    user.rol = UserRole.SUPERADMIN;
  });
  afterAll(() => app.close());

  it.each([UserRole.ADMIN, UserRole.USER])(
    'un %s no administra usuarios ni invitaciones',
    async (rol) => {
      user.rol = rol;
      await http.get('/usuarios').expect(403);
      await http.patch(`/usuarios/${ID}`).send({ activo: false }).expect(403);
      await http.get('/invitaciones').expect(403);
      await http.post('/invitaciones').send({}).expect(403);
      await http.post(`/invitaciones/${ID}/regenerar`).expect(403);
      await http.delete(`/invitaciones/${ID}`).expect(403);
      for (const mock of [
        ...Object.values(usuarios),
        ...Object.values(invitaciones),
      ]) {
        expect(mock).not.toHaveBeenCalled();
      }
    },
  );

  it('convierte y valida los filtros', async () => {
    await http.get('/usuarios?activo=false&q=%20a%20&limit=5').expect(200);
    expect(usuarios.findAll).toHaveBeenCalledWith({
      activo: false,
      q: 'a',
      limit: 5,
    });
    await http.get('/usuarios?activo=no').expect(400);
    await http.get('/usuarios?limit=101').expect(400);
    await http.get('/usuarios?limit=x').expect(400);
  });

  it('no acepta campos ajenos al cambiar un usuario', async () => {
    await http.patch(`/usuarios/${ID}`).send({ activo: false }).expect(200);
    expect(usuarios.update).toHaveBeenCalledWith(ID, { activo: false }, user);
    await http.patch(`/usuarios/${ID}`).send({ email: 'x@x.co' }).expect(400);
    await http.patch(`/usuarios/${ID}`).send({ activo: 'false' }).expect(400);
  });

  it.each([{ tenantId: null }, { rol: null }, { activo: null }])(
    'rechaza %j en lugar de ignorarlo',
    async (body) => {
      await http.patch(`/usuarios/${ID}`).send(body).expect(400);
      expect(usuarios.update).not.toHaveBeenCalled();
    },
  );

  it('invita con el email normalizado y administra el enlace', async () => {
    await http
      .post('/invitaciones')
      .send({ email: '  Nueva@Test.com ', rol: 'USER', tenantId: ID })
      .expect(201);
    expect(invitaciones.create).toHaveBeenCalledWith(
      { email: 'nueva@test.com', rol: 'USER', tenantId: ID },
      'super-1',
    );
    await http
      .post('/invitaciones')
      .send({ email: 'x', rol: 'USER' })
      .expect(400);
    await http.post(`/invitaciones/${ID}/regenerar`).expect(200);
    await http.delete(`/invitaciones/${ID}`).expect(204);
    expect(invitaciones.cancel).toHaveBeenCalledWith(ID);
  });

  it('valida el token y la contraseña al aceptar', async () => {
    user.rol = UserRole.USER;
    const send = (body: object) =>
      http.post('/invitaciones/aceptar').send(body);
    await http
      .post('/invitaciones/consultar')
      .send({ token: TOKEN })
      .expect(200);
    await http.post('/invitaciones/consultar').send({ token: 'x' }).expect(400);
    await send({ token: TOKEN, password: '1234567' }).expect(400);
    await send({ token: TOKEN, password: 'a'.repeat(73) }).expect(400);
    // 40 caracteres, 80 bytes
    await send({ token: TOKEN, password: 'ñ'.repeat(40) }).expect(400);
    await send({ token: TOKEN, password: '12345678', rol: 'ADMIN' }).expect(
      400,
    );
    expect(invitaciones.accept).not.toHaveBeenCalled();
    await send({ token: TOKEN, password: '12345678' }).expect(201);
    expect(invitaciones.accept).toHaveBeenCalledTimes(1);
  });
});
