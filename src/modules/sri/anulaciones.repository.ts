import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { DatabaseService, type OrmTx } from '../../database/database.service';
import {
  anulacion_solicitudes,
  type AnulacionSolicitudesInsert,
  type AnulacionSolicitudesSelect,
} from '../../database/schema';

@Injectable()
export class AnulacionesRepository {
  constructor(private readonly db: DatabaseService) {}

  async findById(
    id: string,
    tx?: OrmTx,
  ): Promise<AnulacionSolicitudesSelect | undefined> {
    const [row] = await (tx ?? this.db.orm)
      .select()
      .from(anulacion_solicitudes)
      .where(eq(anulacion_solicitudes.id, id));
    return row;
  }

  async findPendientes(
    claveAcceso: string,
    tx?: OrmTx,
  ): Promise<Pick<AnulacionSolicitudesSelect, 'id' | 'creado_at'>[]> {
    return (tx ?? this.db.orm)
      .select({
        id: anulacion_solicitudes.id,
        creado_at: anulacion_solicitudes.creado_at,
      })
      .from(anulacion_solicitudes)
      .where(
        and(
          eq(anulacion_solicitudes.comprobante_clave_acceso, claveAcceso),
          eq(anulacion_solicitudes.estado, 'PENDIENTE'),
        ),
      );
  }

  async create(
    data: AnulacionSolicitudesInsert,
    tx: OrmTx,
  ): Promise<AnulacionSolicitudesSelect> {
    const [row] = await tx
      .insert(anulacion_solicitudes)
      .values(data)
      .returning();
    return row;
  }

  /** Registra una solicitud que no necesita respuesta del receptor. */
  async createAceptada(
    data: AnulacionSolicitudesInsert,
    tx: OrmTx,
  ): Promise<AnulacionSolicitudesSelect> {
    const [row] = await tx
      .insert(anulacion_solicitudes)
      .values({ ...data, estado: 'ACEPTADA', respondido_at: sql`now()` })
      .returning();
    return row;
  }

  /**
   * Responde una solicitud solo si sigue pendiente. `false` si no: otra
   * respuesta llegó antes.
   */
  async responder(
    id: string,
    estado: 'ACEPTADA' | 'RECHAZADA',
    motivo: string | null,
    tx: OrmTx,
  ): Promise<boolean> {
    return this.cerrar(
      id,
      { estado, respuesta_motivo: motivo, respondido_at: sql`now()` },
      tx,
    );
  }

  /** Marca vencida una solicitud solo si sigue pendiente. */
  async expirar(id: string, tx: OrmTx): Promise<boolean> {
    return this.cerrar(id, { estado: 'EXPIRADA' }, tx);
  }

  private async cerrar(
    id: string,
    changes: PgUpdateSetSource<typeof anulacion_solicitudes>,
    tx: OrmTx,
  ): Promise<boolean> {
    const rows = await tx
      .update(anulacion_solicitudes)
      .set({ ...changes, actualizado_at: sql`now()` })
      .where(
        and(
          eq(anulacion_solicitudes.id, id),
          eq(anulacion_solicitudes.estado, 'PENDIENTE'),
        ),
      )
      .returning({ id: anulacion_solicitudes.id });
    return rows.length > 0;
  }
}
