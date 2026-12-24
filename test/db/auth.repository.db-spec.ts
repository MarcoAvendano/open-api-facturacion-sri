import { AuthRepository } from '../../src/modules/auth/auth.repository';
import { UserRole } from '../../src/modules/auth/dto/auth.dto';
import { connectTestDatabase, type TestDatabase } from './connect';

const UNKNOWN_ID = '11111111-1111-1111-1111-111111111111';

describe('AuthRepository', () => {
  let db: TestDatabase;
  let repository: AuthRepository;
  let activeTenant: string;
  let inactiveTenant: string;

  beforeAll(async () => {
    db = await connectTestDatabase();
    repository = new AuthRepository(db);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO tenants (nombre, estado)
       VALUES ('Activo', 'ACTIVO'), ('Inactivo', 'INACTIVO') RETURNING id`,
    );
    [activeTenant, inactiveTenant] = rows.map((row) => row.id);
  });

  afterAll(async () => {
    await db.onModuleDestroy();
  });

  const createUser = (email: string, tenant_id: string | null = null) =>
    repository.createUser({
      email,
      password_hash: 'hash',
      rol: UserRole.ADMIN,
      tenant_id,
    });

  it('crea un usuario activo y devuelve solo sus datos públicos', async () => {
    const created = await createUser('crear@test.com', activeTenant);

    expect(created).toEqual({
      id: expect.any(String),
      email: 'crear@test.com',
      rol: 'ADMIN',
      tenant_id: activeTenant,
    });
    expect(await repository.findByEmail('crear@test.com')).toEqual({
      ...created,
      password_hash: 'hash',
      activo: true,
      tenant_estado: 'ACTIVO',
    });
  });

  it('rechaza un email duplicado con el código de pg', async () => {
    await createUser('duplicado@test.com');
    await expect(createUser('duplicado@test.com')).rejects.toMatchObject({
      code: '23505',
    });
  });

  it('indica si existe un email', async () => {
    await createUser('existe@test.com');
    expect(await repository.emailExists('existe@test.com')).toBe(true);
    expect(await repository.emailExists('no-existe@test.com')).toBe(false);
  });

  it('no distingue mayúsculas en el email y prefiere la coincidencia exacta', async () => {
    const lower = await createUser('doble@test.com');
    expect((await repository.findByEmail('Doble@Test.com'))?.id).toBe(lower.id);
    expect(await repository.emailExists('DOBLE@test.com')).toBe(true);

    const upper = await createUser('Doble@Test.com');
    expect((await repository.findByEmail('Doble@Test.com'))?.id).toBe(upper.id);
    expect((await repository.findByEmail('doble@test.com'))?.id).toBe(lower.id);
  });

  it.each(['İlker@test.com', 'ΟΔΟΣ@test.com', 'MUÑOZ@test.com'])(
    'encuentra %s, con letras fuera del inglés',
    async (email) => {
      await createUser(email);
      expect((await repository.findByEmail(email))?.email).toBe(email);
      expect(await repository.emailExists(email)).toBe(true);
    },
  );

  it('entre cuentas casi iguales elige siempre la más antigua', async () => {
    const first = await createUser('Gemela@test.com');
    await createUser('gemela@test.com');
    // Reescribir la fila la mueve al final de la tabla
    await repository.updateLastLogin(first.id);
    expect((await repository.findByEmail('GEMELA@test.com'))?.id).toBe(
      first.id,
    );
  });

  it('solo reconoce tenants activos', async () => {
    expect(await repository.activeTenantExists(activeTenant)).toBe(true);
    expect(await repository.activeTenantExists(inactiveTenant)).toBe(false);
    expect(await repository.activeTenantExists(UNKNOWN_ID)).toBe(false);
  });

  it('obtiene el perfil con y sin tenant', async () => {
    const withTenant = await createUser('perfil1@test.com', activeTenant);
    const withoutTenant = await createUser('perfil2@test.com');

    expect(await repository.findProfile(withTenant.id)).toEqual({
      ...withTenant,
      activo: true,
      tenant_nombre: 'Activo',
    });
    expect(await repository.findProfile(withoutTenant.id)).toEqual({
      ...withoutTenant,
      activo: true,
      tenant_nombre: null,
    });
  });

  it('actualiza last_login y la contraseña solo del usuario indicado', async () => {
    const user = await createUser('cambia@test.com');
    const other = await createUser('intacto@test.com');

    await repository.updateLastLogin(user.id);
    await repository.updatePassword(user.id, 'nuevo-hash');

    expect(await repository.findCredentials(user.id)).toEqual({
      id: user.id,
      password_hash: 'nuevo-hash',
    });
    expect(await repository.findCredentials(other.id)).toEqual({
      id: other.id,
      password_hash: 'hash',
    });
    const { rows } = await db.query(
      `SELECT email, last_login IS NOT NULL AS conectado, updated_at > created_at AS modificado
       FROM usuarios WHERE id = ANY($1) ORDER BY email`,
      [[user.id, other.id]],
    );
    expect(rows).toEqual([
      { email: 'cambia@test.com', conectado: true, modificado: true },
      { email: 'intacto@test.com', conectado: false, modificado: false },
    ]);
  });

  it('obtiene los datos vigentes de un usuario y el estado de su tenant', async () => {
    const withTenant = await createUser('estado1@test.com', inactiveTenant);
    const withoutTenant = await createUser('estado2@test.com');
    await db.query('UPDATE usuarios SET activo = false WHERE id = $1', [
      withoutTenant.id,
    ]);

    expect(await repository.findStatus(withTenant.id)).toEqual({
      ...withTenant,
      activo: true,
      tenant_estado: 'INACTIVO',
    });
    expect(await repository.findStatus(withoutTenant.id)).toEqual({
      ...withoutTenant,
      activo: false,
      tenant_estado: null,
    });
  });

  it('devuelve undefined si el usuario no existe', async () => {
    expect(await repository.findByEmail('nadie@test.com')).toBeUndefined();
    expect(await repository.findProfile(UNKNOWN_ID)).toBeUndefined();
    expect(await repository.findCredentials(UNKNOWN_ID)).toBeUndefined();
    expect(await repository.findStatus(UNKNOWN_ID)).toBeUndefined();
  });
});
