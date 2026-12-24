import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ACCESO_CAMBIADO,
  type AccesoCambiado,
} from '../../common/events/acceso.events';
import { DatabaseService, type OrmTx } from '../../database/database.service';
import { JwtPayload, UserRole } from '../auth/dto/auth.dto';
import {
  PaginatedUsuariosResponseDto,
  QueryUsuariosDto,
  UpdateUsuarioDto,
  UsuarioResponseDto,
} from './dto';
import { UsuariosRepository, type UsuarioPublico } from './usuarios.repository';

@Injectable()
export class UsuariosService {
  private readonly logger = new Logger(UsuariosService.name);

  constructor(
    private readonly repository: UsuariosRepository,
    private readonly db: DatabaseService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async findAll(
    query: QueryUsuariosDto,
  ): Promise<PaginatedUsuariosResponseDto> {
    const limit = query.limit ?? 20;
    // Una fila de más indica si hay otra página
    const rows = await this.repository.findMany({ ...query, limit: limit + 1 });
    const hasMore = rows.length > limit;
    const data = rows.slice(0, limit).map((row) => this.toResponse(row));
    return {
      data,
      nextCursor: hasMore ? data[data.length - 1].id : null,
      hasMore,
    };
  }

  async update(
    id: string,
    dto: UpdateUsuarioDto,
    actor: JwtPayload,
  ): Promise<UsuarioResponseDto> {
    const updated = await this.db.transaction(async (tx) => {
      // Con las filas bloqueadas, dos superadmins no pueden quitarse el acceso
      // a la vez: el segundo ya no figura aquí. Como nadie se lo quita a sí
      // mismo, siempre queda al menos uno.
      const superadmins = await this.repository.lockActiveSuperadmins(tx);
      if (!superadmins.includes(actor.sub)) {
        throw new ForbiddenException('Se requiere un SUPERADMIN activo');
      }

      const current = await this.repository.findById(id, tx);
      if (!current) {
        throw new NotFoundException(`Usuario con ID ${id} no encontrado`);
      }

      const rol = dto.rol ?? current.rol;
      const activo = dto.activo ?? current.activo;
      // El id de la base y no el de la URL, que puede venir en mayúsculas
      if (current.id === actor.sub && (rol !== current.rol || !activo)) {
        throw new BadRequestException(
          'No puede cambiar su propio rol ni desactivar su cuenta',
        );
      }

      let tenantId = current.tenant_id;
      if (dto.rol || dto.tenantId) {
        const requested =
          dto.tenantId ??
          (rol === UserRole.SUPERADMIN ? null : current.tenant_id);
        tenantId = await this.resolveTenant(rol, requested, {
          current: current.tenant_id,
          tx,
        });
      }

      await this.repository.update(
        id,
        { rol, activo, tenant_id: tenantId },
        tx,
      );
      return this.repository.findById(id, tx);
    });

    // Con el id de la base: el de la URL puede venir en mayúsculas
    const cambio: AccesoCambiado = { usuarioId: updated!.id };
    this.eventEmitter.emit(ACCESO_CAMBIADO, cambio);
    this.logger.log(`Usuario actualizado: ${id} (por ${actor.sub})`);
    return this.toResponse(updated!);
  }

  /**
   * Un SUPERADMIN no pertenece a ningún tenant; los demás roles necesitan uno
   * activo. `current` es el que ya tenía: conservarlo siempre se permite. Con
   * `tx`, consulta por la conexión de la transacción y no ocupa otra.
   */
  async resolveTenant(
    rol: UserRole,
    tenantId: string | null | undefined,
    { current, tx }: { current?: string | null; tx?: OrmTx } = {},
  ): Promise<string | null> {
    if (rol === UserRole.SUPERADMIN) {
      if (tenantId) {
        throw new BadRequestException('Un SUPERADMIN no lleva tenant');
      }
      return null;
    }
    if (!tenantId) {
      throw new BadRequestException(`Un usuario ${rol} necesita un tenant`);
    }
    if (
      tenantId !== current &&
      !(await this.repository.activeTenantExists(tenantId, tx))
    ) {
      throw new NotFoundException(
        `Tenant con ID ${tenantId} no encontrado o inactivo`,
      );
    }
    return tenantId;
  }

  private toResponse(row: UsuarioPublico): UsuarioResponseDto {
    return {
      id: row.id,
      email: row.email,
      rol: row.rol,
      tenantId: row.tenant_id,
      tenantNombre: row.tenant_nombre,
      activo: row.activo,
      lastLogin: row.last_login,
      createdAt: row.created_at,
    };
  }
}
