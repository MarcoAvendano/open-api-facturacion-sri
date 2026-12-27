import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  DatabaseService,
  type OrmTx,
} from '../../../database/database.service';
import {
  comprobantes,
  referencias_externas as referencias,
  type ComprobantesSelect,
  type ReferenciasExternasInsert,
  type ReferenciasExternasSelect,
  type ReferenciasExternasUpdate,
} from '../../../database/schema';
import type { ReservaReferencia } from '../interfaces/contexto-emision';

/**
 * Sin clave de acceso, una reserva más vieja que esto quedó abandonada. En cola
 * puede esperar mucho sin estarlo: el worker la libera al agotar los intentos.
 */
const MINUTOS_ABANDONO = 5;
const MINUTOS_ABANDONO_EN_COLA = 24 * 60;

export type ClaveReferencia = Pick<
  ReferenciasExternasInsert,
  'emisor_id' | 'ambiente' | 'tipo_comprobante' | 'referencia'
>;

export type ReservaBloqueada = ReferenciasExternasSelect & {
  abandonada: boolean;
};

const deLaClave = (clave: ClaveReferencia) =>
  and(
    eq(referencias.emisor_id, clave.emisor_id),
    eq(referencias.ambiente, clave.ambiente),
    eq(referencias.tipo_comprobante, clave.tipo_comprobante),
    eq(referencias.referencia, clave.referencia),
  );

/** La reserva, solo si sigue siendo de estos datos y no se ha enviado. */
const sinEnviar = ({ id, hash }: ReservaReferencia) =>
  and(
    eq(referencias.id, id),
    eq(referencias.hash, hash),
    isNull(referencias.clave_acceso),
  );

@Injectable()
export class ReferenciasRepository {
  constructor(private readonly db: DatabaseService) {}

  transaction<T>(callback: (tx: OrmTx) => Promise<T>): Promise<T> {
    return this.db.transaction(callback);
  }

  /** `undefined` si la referencia ya existe. */
  async insertar(
    data: ReferenciasExternasInsert,
    tx?: OrmTx,
  ): Promise<string | undefined> {
    const [row] = await (tx ?? this.db.orm)
      .insert(referencias)
      .values(data)
      .onConflictDoNothing()
      .returning({ id: referencias.id });
    return row?.id;
  }

  async bloquear(
    clave: ClaveReferencia,
    tx: OrmTx,
  ): Promise<ReservaBloqueada | undefined> {
    const [row] = await tx
      .select()
      .from(referencias)
      .where(deLaClave(clave))
      .for('update');
    if (!row) return undefined;
    const minutos = row.en_cola ? MINUTOS_ABANDONO_EN_COLA : MINUTOS_ABANDONO;
    // Con la hora de la base, no la de esta instancia
    const [{ abandonada }] = await tx
      .select({
        abandonada: sql<boolean>`${referencias.updated_at} < now() - make_interval(mins => ${minutos})`,
      })
      .from(referencias)
      .where(eq(referencias.id, row.id));
    return { ...row, abandonada };
  }

  async cambiar(
    id: string,
    changes: ReferenciasExternasUpdate,
    tx: OrmTx,
  ): Promise<void> {
    await tx
      .update(referencias)
      .set({ ...changes, updated_at: sql`now()` })
      .where(eq(referencias.id, id));
  }

  async findById(id: string): Promise<ReferenciasExternasSelect | undefined> {
    const [row] = await this.db.orm
      .select()
      .from(referencias)
      .where(eq(referencias.id, id));
    return row;
  }

  /** Compare-and-set: de cada reserva sale como mucho un envío. */
  async marcarEnvio(
    reserva: ReservaReferencia,
    claveAcceso: string,
  ): Promise<boolean> {
    const rows = await this.db.orm
      .update(referencias)
      .set({ clave_acceso: claveAcceso, updated_at: sql`now()` })
      .where(sinEnviar(reserva))
      .returning({ id: referencias.id });
    return rows.length > 0;
  }

  async liberar(reserva: ReservaReferencia): Promise<void> {
    const { anterior } = reserva;
    if (anterior) {
      await this.db.orm
        .update(referencias)
        .set({ hash: anterior.hash, clave_acceso: anterior.claveAcceso })
        .where(sinEnviar(reserva));
    } else {
      await this.db.orm.delete(referencias).where(sinEnviar(reserva));
    }
  }

  async findComprobante(
    claveAcceso: string,
    tx?: OrmTx,
  ): Promise<ComprobantesSelect | undefined> {
    const [row] = await (tx ?? this.db.orm)
      .select()
      .from(comprobantes)
      .where(eq(comprobantes.clave_acceso, claveAcceso));
    return row;
  }

  async marcarPendiente(comprobanteId: string, tx: OrmTx): Promise<void> {
    await tx
      .update(comprobantes)
      .set({ estado: 'PENDIENTE', updated_at: sql`now()` })
      .where(eq(comprobantes.id, comprobanteId));
  }
}
