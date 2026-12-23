import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import { sameEmail } from '../../database/same-email';
import { tenants, usuarios, type UsuariosInsert } from '../../database/schema';

type NewUser = Pick<
  UsuariosInsert,
  'email' | 'password_hash' | 'rol' | 'tenant_id'
>;

/** Acceso a datos de autenticación. Sin reglas de negocio ni errores HTTP. */
@Injectable()
export class AuthRepository {
  constructor(private readonly db: DatabaseService) {}

  async findByEmail(email: string) {
    const [user] = await this.db.orm
      .select({
        id: usuarios.id,
        email: usuarios.email,
        password_hash: usuarios.password_hash,
        rol: usuarios.rol,
        tenant_id: usuarios.tenant_id,
        activo: usuarios.activo,
        tenant_estado: tenants.estado,
      })
      .from(usuarios)
      .leftJoin(tenants, eq(tenants.id, usuarios.tenant_id))
      .where(sameEmail(email))
      // Cuentas anteriores pueden diferir solo en mayúsculas: gana la exacta y
      // después la más antigua
      .orderBy(
        desc(eq(usuarios.email, email)),
        asc(usuarios.created_at),
        asc(usuarios.id),
      )
      .limit(1);
    return user as typeof user | undefined;
  }

  async emailExists(email: string): Promise<boolean> {
    const rows = await this.db.orm
      .select({ id: usuarios.id })
      .from(usuarios)
      .where(sameEmail(email))
      .limit(1);
    return rows.length > 0;
  }

  async activeTenantExists(tenantId: string): Promise<boolean> {
    const rows = await this.db.orm
      .select({ id: tenants.id })
      .from(tenants)
      .where(and(eq(tenants.id, tenantId), eq(tenants.estado, 'ACTIVO')))
      .limit(1);
    return rows.length > 0;
  }

  async createUser(data: NewUser) {
    const [user] = await this.db.orm
      .insert(usuarios)
      .values({ ...data, activo: true })
      .returning({
        id: usuarios.id,
        email: usuarios.email,
        rol: usuarios.rol,
        tenant_id: usuarios.tenant_id,
      });
    return user;
  }

  async findProfile(userId: string) {
    const [user] = await this.db.orm
      .select({
        id: usuarios.id,
        email: usuarios.email,
        rol: usuarios.rol,
        tenant_id: usuarios.tenant_id,
        activo: usuarios.activo,
        tenant_nombre: tenants.nombre,
      })
      .from(usuarios)
      .leftJoin(tenants, eq(tenants.id, usuarios.tenant_id))
      .where(eq(usuarios.id, userId))
      .limit(1);
    return user as typeof user | undefined;
  }

  async findCredentials(userId: string) {
    const [user] = await this.db.orm
      .select({ id: usuarios.id, password_hash: usuarios.password_hash })
      .from(usuarios)
      .where(eq(usuarios.id, userId))
      .limit(1);
    return user as typeof user | undefined;
  }

  /** Datos vigentes que deciden el acceso de un usuario ya autenticado. */
  async findStatus(userId: string) {
    const [user] = await this.db.orm
      .select({
        id: usuarios.id,
        email: usuarios.email,
        rol: usuarios.rol,
        tenant_id: usuarios.tenant_id,
        activo: usuarios.activo,
        tenant_estado: tenants.estado,
      })
      .from(usuarios)
      .leftJoin(tenants, eq(tenants.id, usuarios.tenant_id))
      .where(eq(usuarios.id, userId))
      .limit(1);
    return user as typeof user | undefined;
  }

  async updateLastLogin(userId: string): Promise<void> {
    await this.db.orm
      .update(usuarios)
      .set({ last_login: sql`now()` })
      .where(eq(usuarios.id, userId));
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.db.orm
      .update(usuarios)
      .set({ password_hash: passwordHash, updated_at: sql`now()` })
      .where(eq(usuarios.id, userId));
  }
}
