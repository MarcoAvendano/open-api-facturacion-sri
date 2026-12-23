import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import { comprobantes, emisores } from '../../database/schema';

/** Emisor de un evento y el tenant al que pertenece (puede no tener). */
export interface EventOwner {
  emisorId: string;
  tenantId: string | null;
}

const columnas = { emisorId: emisores.id, tenantId: emisores.tenant_id };

@Injectable()
export class EventOwnerRepository {
  constructor(private readonly db: DatabaseService) {}

  async findByEmisorId(emisorId: string): Promise<EventOwner | undefined> {
    const rows = await this.db.orm
      .select(columnas)
      .from(emisores)
      .where(eq(emisores.id, emisorId));
    return rows[0];
  }

  /** `clave_acceso` es única: hay como máximo un comprobante. */
  async findByClaveAcceso(
    claveAcceso: string,
  ): Promise<EventOwner | undefined> {
    const rows = await this.db.orm
      .select(columnas)
      .from(comprobantes)
      .innerJoin(emisores, eq(emisores.id, comprobantes.emisor_id))
      .where(eq(comprobantes.clave_acceso, claveAcceso));
    return rows[0];
  }

  /** Hasta dos: basta para saber si el RUC es de un solo emisor. */
  async findByRuc(ruc: string): Promise<EventOwner[]> {
    return this.db.orm
      .select(columnas)
      .from(emisores)
      .where(eq(emisores.ruc, ruc))
      .limit(2);
  }
}
