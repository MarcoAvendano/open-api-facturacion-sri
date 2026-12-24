import { Injectable, Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DatabaseService } from '../../database/database.service';
import { comprobantes, emisores } from '../../database/schema';
import { bloquearCatalogo, vincularComprobante } from './vinculos.repository';

@Injectable()
export class VinculoCatalogoService {
  private readonly logger = new Logger(VinculoCatalogoService.name);

  constructor(private readonly db: DatabaseService) {}

  /**
   * Se llama con el comprobante ya guardado y confirmado, al emitir y cuando
   * pasa a AUTORIZADO. Corre en su propia transacción y nunca lanza: el
   * catálogo no puede afectar a una emisión.
   */
  async vincular(claveAcceso: string): Promise<void> {
    try {
      await this.db.transaction(async (tx) => {
        const [comprobante] = await tx
          .select({ id: comprobantes.id, tenantId: emisores.tenant_id })
          .from(comprobantes)
          .innerJoin(emisores, eq(comprobantes.emisor_id, emisores.id))
          .where(eq(comprobantes.clave_acceso, claveAcceso));
        if (!comprobante?.tenantId) return;
        // La respuesta de la emisión espera aquí: no indefinidamente
        await tx.execute(sql`set local lock_timeout = '5s'`);
        await bloquearCatalogo(tx, comprobante.tenantId);
        await vincularComprobante(tx, comprobante.tenantId, comprobante.id);
      });
    } catch (error) {
      this.logger.error(
        `No se pudo vincular ...${claveAcceso.slice(-8)} con el catálogo: ${(error as Error).message}`,
      );
    }
  }
}
