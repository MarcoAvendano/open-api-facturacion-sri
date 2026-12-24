import { createHash } from 'crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ACCESO_CAMBIADO } from '../../src/common/events/acceso.events';
import { InvitacionesRepository } from '../../src/modules/usuarios/invitaciones.repository';
import { InvitacionesService } from '../../src/modules/usuarios/invitaciones.service';
import { UsuariosRepository } from '../../src/modules/usuarios/usuarios.repository';
import { UsuariosService } from '../../src/modules/usuarios/usuarios.service';
import { UserRole, type JwtPayload } from '../../src/modules/auth/dto/auth.dto';
import { connectTestDatabase, type TestDatabase } from './connect';

const uid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const [ANA, BETO, CARLA] = [uid(1), uid(2), uid(3)];
const [ACTIVO, SUSPENDIDO] = [uid(8), uid(9)];
const { SUPERADMIN, ADMIN, USER } = UserRole;
const as = (sub: string) => ({ sub }) as JwtPayload;

describe('usuarios e invitaciones', () => {
  const events = new EventEmitter2();
  const accessChanged = jest.fn();
  let db: TestDatabase;
  let usuarios: UsuariosService;
  let invitaciones: InvitacionesService;

  beforeAll(async () => {
    db = await connectTestDatabase();
    events.on(ACCESO_CAMBIADO, accessChanged);
    const repository = new UsuariosRepository(db);
    usuarios = new UsuariosService(repository, db, events);
    invitaciones = new InvitacionesService(
      new InvitacionesRepository(db),
      repository,
      usuarios,
    );
  });

  afterAll(() => db.onModuleDestroy());

  beforeEach(async () => {
    accessChanged.mockReset();
    await db.query('TRUNCATE tenants, usuarios, invitaciones CASCADE');
    await db.query(
      `INSERT INTO tenants (id, nombre, estado) VALUES
        ('${ACTIVO}', 'Acme', 'ACTIVO'), ('${SUSPENDIDO}', 'Beta', 'SUSPENDIDO')`,
    );
    await db.query(
      `INSERT INTO usuarios (id, email, password_hash, rol, tenant_id) VALUES
        ('${CARLA}', 'carla@test.com', 'h', 'USER', '${ACTIVO}'),
        ('${ANA}', 'ana@test.com', 'h', 'SUPERADMIN', NULL),
        ('${BETO}', 'beto@test.com', 'h', 'SUPERADMIN', NULL)`,
    );
  });

  const find = async (id: string) => {
    const { rows } = await db.query<{
      rol: string;
      tenant_id: string | null;
      activo: boolean;
    }>('SELECT rol, tenant_id, activo FROM usuarios WHERE id = $1', [id]);
    return rows[0];
  };

  describe('listado', () => {
    const emails = async (query: Parameters<typeof usuarios.findAll>[0]) =>
      (await usuarios.findAll(query)).data.map((user) => user.email);

    it('ordena por email, pagina y no expone el hash', async () => {
      const first = await usuarios.findAll({ limit: 2 });
      expect(first.data.map((user) => user.email)).toEqual([
        'ana@test.com',
        'beto@test.com',
      ]);
      expect(first).toMatchObject({ hasMore: true, nextCursor: BETO });
      expect(first.data[0]).toEqual({
        id: ANA,
        email: 'ana@test.com',
        rol: SUPERADMIN,
        tenantId: null,
        tenantNombre: null,
        activo: true,
        lastLogin: null,
        createdAt: expect.any(Date) as Date,
      });

      const second = await usuarios.findAll({ limit: 2, cursor: BETO });
      expect(second.data).toMatchObject([
        { email: 'carla@test.com', tenantNombre: 'Acme' },
      ]);
      expect(second).toMatchObject({ hasMore: false, nextCursor: null });
    });

    it('filtra por texto, rol, tenant y estado', async () => {
      await db.query('UPDATE usuarios SET activo = false WHERE id = $1', [
        BETO,
      ]);
      expect(await emails({ q: 'ARLA' })).toEqual(['carla@test.com']);
      expect(await emails({ q: '_' })).toEqual([]);
      expect(await emails({ rol: SUPERADMIN, activo: false })).toEqual([
        'beto@test.com',
      ]);
      expect(await emails({ activo: true, tenantId: ACTIVO })).toEqual([
        'carla@test.com',
      ]);
    });
  });

  describe('cambios', () => {
    it('cambia rol, tenant y estado', async () => {
      expect(
        await usuarios.update(CARLA, { rol: ADMIN }, as(ANA)),
      ).toMatchObject({ rol: ADMIN, tenantId: ACTIVO });
      expect(accessChanged.mock.calls).toEqual([[{ usuarioId: CARLA }]]);
      await usuarios.update(CARLA, { rol: SUPERADMIN }, as(ANA));
      expect(await find(CARLA)).toEqual({
        rol: SUPERADMIN,
        tenant_id: null,
        activo: true,
      });
      await usuarios.update(
        CARLA,
        { rol: USER, tenantId: ACTIVO, activo: false },
        as(ANA),
      );
      expect(await find(CARLA)).toEqual({
        rol: USER,
        tenant_id: ACTIVO,
        activo: false,
      });
    });

    it.each([
      ['un ADMIN sin tenant', BETO, { rol: ADMIN }, 'necesita un tenant'],
      [
        'un SUPERADMIN con tenant',
        CARLA,
        { rol: SUPERADMIN, tenantId: ACTIVO },
        'no lleva tenant',
      ],
      ['un tenant suspendido', CARLA, { tenantId: SUSPENDIDO }, 'inactivo'],
      ['quitarse el rol', ANA, { rol: USER, tenantId: ACTIVO }, 'su propio'],
      ['desactivarse', ANA, { activo: false }, 'desactivar su cuenta'],
      ['un usuario inexistente', uid(7), { activo: false }, 'no encontrado'],
    ])('rechaza %s sin cambiar nada', async (_case, id, dto, message) => {
      const before = await find(id);
      await expect(usuarios.update(id, dto, as(ANA))).rejects.toThrow(message);
      expect(await find(id)).toEqual(before);
      expect(accessChanged).not.toHaveBeenCalled();
    });

    it('no permite desactivarse con el id propio en mayúsculas', async () => {
      const dora = 'abcdefab-0000-4000-8000-00000000000a';
      await db.query(
        `INSERT INTO usuarios (id, email, password_hash, rol) VALUES
          ('${dora}', 'dora@test.com', 'h', 'SUPERADMIN')`,
      );
      await expect(
        usuarios.update(dora.toUpperCase(), { activo: false }, as(dora)),
      ).rejects.toThrow('desactivar su cuenta');
      expect(await find(dora)).toMatchObject({ activo: true });
    });

    it('permite desactivar a un usuario de un tenant suspendido', async () => {
      await db.query('UPDATE usuarios SET tenant_id = $1 WHERE id = $2', [
        SUSPENDIDO,
        CARLA,
      ]);
      await usuarios.update(CARLA, { activo: false }, as(ANA));
      expect(await find(CARLA)).toMatchObject({ activo: false });
    });

    it('no necesita más conexiones que la de su transacción', async () => {
      const single = await connectTestDatabase({
        DB_POOL_MAX: 1,
        DB_CONNECTION_TIMEOUT: 1000,
      });
      try {
        const service = new UsuariosService(
          new UsuariosRepository(single),
          single,
          events,
        );
        await service.update(BETO, { rol: USER, tenantId: ACTIVO }, as(ANA));
        expect(await find(BETO)).toMatchObject({ tenant_id: ACTIVO });
      } finally {
        await single.onModuleDestroy();
      }
    });

    it('si dos superadmins se desactivan a la vez, queda uno', async () => {
      const results = await Promise.allSettled([
        usuarios.update(BETO, { activo: false }, as(ANA)),
        usuarios.update(ANA, { activo: false }, as(BETO)),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      const states = [await find(ANA), await find(BETO)];
      expect(states.filter((user) => user.activo)).toHaveLength(1);
    });
  });

  describe('invitaciones', () => {
    const invite = (email = 'nueva@test.com') =>
      invitaciones.create({ email, rol: ADMIN, tenantId: ACTIVO }, ANA);
    const accept = (token: string) =>
      invitaciones.accept({ token, password: 'Segura123' });
    const INVALID = 'La invitación no es válida o ya venció';
    const count = async () => {
      const { rows } = await db.query<{ n: number }>(
        `SELECT count(*)::int n FROM usuarios WHERE email = 'nueva@test.com'`,
      );
      return rows[0].n;
    };

    it('crea la cuenta una sola vez y guarda solo el hash del token', async () => {
      const { token, id, expiraAt } = await invite();
      const hours = (expiraAt.getTime() - Date.now()) / 3_600_000;
      expect(hours).toBeGreaterThan(71.9);
      expect(hours).toBeLessThanOrEqual(72);
      const { rows } = await db.query('SELECT * FROM invitaciones');
      expect(JSON.stringify(rows)).not.toContain(token);
      expect(await invitaciones.findPending()).toMatchObject([
        { id, email: 'nueva@test.com', rol: ADMIN, tenantNombre: 'Acme' },
      ]);

      const expected = {
        email: 'nueva@test.com',
        rol: ADMIN,
        tenantNombre: 'Acme',
        expiraAt,
      };
      expect(await invitaciones.inspect(token)).toEqual(expected);
      expect(await accept(token)).toEqual(expected);
      expect((await usuarios.findAll({ q: 'nueva' })).data).toMatchObject([
        { rol: ADMIN, tenantId: ACTIVO, activo: true },
      ]);
      expect(await invitaciones.findPending()).toEqual([]);
      await expect(accept(token)).rejects.toThrow(INVALID);
      await expect(invitaciones.inspect(token)).rejects.toThrow(INVALID);
      expect(await count()).toBe(1);
    });

    it('dos aceptaciones simultáneas crean una sola cuenta', async () => {
      const { token } = await invite();
      const results = await Promise.allSettled([accept(token), accept(token)]);
      expect(results.map((result) => result.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(await count()).toBe(1);
    });

    it('regenerar invalida el enlace anterior y renueva una vencida', async () => {
      const first = await invite();
      await db.query(
        `UPDATE invitaciones SET expira_at = now() - interval '1 minute'`,
      );
      await expect(accept(first.token)).rejects.toThrow(INVALID);
      expect(await invitaciones.findPending()).toHaveLength(1);

      const second = await invitaciones.renew(first.id);
      await expect(accept(first.token)).rejects.toThrow(INVALID);
      await accept(second.token);
      expect(await count()).toBe(1);
      await expect(invitaciones.renew(first.id)).rejects.toThrow('ya resuelta');
    });

    it('anular invalida el enlace y permite invitar de nuevo', async () => {
      const { id, token } = await invite();
      await invitaciones.cancel(id);
      await expect(accept(token)).rejects.toThrow(INVALID);
      await expect(invitaciones.cancel(id)).rejects.toThrow('ya resuelta');
      await expect(invitaciones.renew(id)).rejects.toThrow('ya resuelta');
      await invite();
      expect(await count()).toBe(0);
    });

    it('no se acepta con el tenant suspendido', async () => {
      const { token } = await invite();
      await db.query(`UPDATE tenants SET estado = 'SUSPENDIDO'`);
      await expect(invitaciones.inspect(token)).rejects.toThrow(INVALID);
      await expect(accept(token)).rejects.toThrow(INVALID);
    });

    it('no crea la cuenta si el tenant se suspende durante la aceptación', async () => {
      const { token } = await invite();
      class SuspendsFirst extends InvitacionesRepository {
        async accept(tokenHash: string, passwordHash: string) {
          await db.query(`UPDATE tenants SET estado = 'SUSPENDIDO'`);
          return super.accept(tokenHash, passwordHash);
        }
      }
      const service = new InvitacionesService(
        new SuspendsFirst(db),
        new UsuariosRepository(db),
        usuarios,
      );
      await expect(
        service.accept({ token, password: 'Segura123' }),
      ).rejects.toThrow(INVALID);
      expect(await count()).toBe(0);
      expect(await invitaciones.findPending()).toHaveLength(1);
    });

    it('si no se puede crear el usuario, la invitación sigue pendiente', async () => {
      const { token } = await invite();
      await db.query(
        `INSERT INTO usuarios (email, password_hash) VALUES ('nueva@test.com', 'h')`,
      );
      const hash = createHash('sha256').update(token).digest('hex');
      await expect(
        new InvitacionesRepository(db).accept(hash, 'h'),
      ).rejects.toMatchObject({ code: '23505' });
      expect(await invitaciones.findPending()).toHaveLength(1);
    });

    it('rechaza un email registrado o ya invitado, sin distinguir mayúsculas', async () => {
      await db.query(
        `UPDATE usuarios SET email = 'Ana@Test.com' WHERE id = $1`,
        [ANA],
      );
      await expect(invite('ana@test.com')).rejects.toThrow(
        'Ya existe un usuario',
      );
      const { token } = await invite();
      await expect(invite('NUEVA@test.com')).rejects.toThrow('pendiente');

      await db.query(
        `INSERT INTO usuarios (email, password_hash) VALUES ('nueva@test.com', 'h')`,
      );
      await expect(accept(token)).rejects.toThrow('Ya existe un usuario');
      expect(await invitaciones.findPending()).toHaveLength(1);
    });

    it.each([
      [{ rol: USER }, 'necesita un tenant'],
      [{ rol: SUPERADMIN, tenantId: ACTIVO }, 'no lleva tenant'],
      [{ rol: USER, tenantId: SUSPENDIDO }, 'inactivo'],
    ])('rechaza invitar con %j', async (data, message) => {
      await expect(
        invitaciones.create({ email: 'x@test.com', ...data }, ANA),
      ).rejects.toThrow(message);
      expect(await invitaciones.findPending()).toEqual([]);
    });
  });
});
