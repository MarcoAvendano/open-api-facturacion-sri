import { Injectable, Logger } from '@nestjs/common';
import type { AuditoriaSelect } from '../../database/schema';
import { AuditRepository, type AuditFilters } from './audit.repository';

export interface AuditEntry {
  usuarioId?: string;
  usuarioEmail?: string;
  tenantId?: string;
  ipAddress?: string;
  userAgent?: string;
  accion: string;
  recurso: string;
  recursoId?: string;
  descripcion?: string;
  datosAnteriores?: Record<string, any>;
  datosNuevos?: Record<string, any>;
  metadata?: Record<string, any>;
  exitoso?: boolean;
  error?: string;
  duracionMs?: number;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly repository: AuditRepository) {}

  /**
   * Registra un evento de auditoría.
   * Fire-and-forget: nunca debe bloquear el flujo principal.
   */
  async log(entry: AuditEntry): Promise<void> {
    try {
      await this.repository.insert({
        usuario_id: entry.usuarioId || null,
        usuario_email: entry.usuarioEmail || null,
        tenant_id: entry.tenantId || null,
        ip_address: entry.ipAddress || null,
        user_agent: entry.userAgent || null,
        accion: entry.accion,
        recurso: entry.recurso,
        recurso_id: entry.recursoId || null,
        descripcion: entry.descripcion || null,
        datos_anteriores: entry.datosAnteriores || null,
        datos_nuevos: entry.datosNuevos || null,
        metadata: entry.metadata || null,
        exitoso: entry.exitoso ?? true,
        error: entry.error || null,
        duracion_ms: entry.duracionMs ?? null,
      });
    } catch (error) {
      // Nunca fallar por auditoría — loguear y continuar
      this.logger.error(
        `Error al registrar auditoría [${entry.accion}/${entry.recurso}]: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Buscar registros de auditoría con filtros y paginación
   */
  async search(
    filters: AuditFilters & { page?: number; limit?: number },
  ): Promise<{
    data: AuditoriaSelect[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    const page = filters.page || 1;
    const limit = Math.min(filters.limit || 50, 100);
    const offset = (page - 1) * limit;

    const [total, data] = await Promise.all([
      this.repository.count(filters),
      this.repository.findMany(filters, limit, offset),
    ]);

    return { data, total, page, totalPages: Math.ceil(total / limit) };
  }
}
