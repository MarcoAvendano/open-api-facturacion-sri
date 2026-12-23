import { Injectable, Logger } from '@nestjs/common';
import { extractRucFromClaveAcceso } from '../../modules/sri/utils/clave-acceso.utils';
import {
  EventOwnerRepository,
  type EventOwner,
} from './event-owner.repository';

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

/**
 * Determina de quién es un evento o comprobante, para no exponerlo a otro
 * tenant. Sin certeza devuelve `undefined`: quien consume debe negar el acceso.
 */
@Injectable()
export class EventOwnerService {
  private readonly logger = new Logger(EventOwnerService.name);

  constructor(private readonly repository: EventOwnerRepository) {}

  /**
   * En orden: `emisorId`; el comprobante guardado con la `claveAcceso`;
   * `emisorRuc` o el RUC de la clave, solo si lo tiene un único emisor.
   * Un `emisorId` presente decide solo, aunque no exista.
   */
  async resolve(
    payload: Record<string, unknown>,
  ): Promise<EventOwner | undefined> {
    const emisorId = text(payload.emisorId);
    const claveAcceso = text(payload.claveAcceso);
    let ruc = text(payload.emisorRuc);

    try {
      if (emisorId) {
        return await this.repository.findByEmisorId(emisorId);
      }

      if (claveAcceso) {
        const owner = await this.repository.findByClaveAcceso(claveAcceso);
        if (owner) return owner;
        if (!ruc && /^\d{49}$/.test(claveAcceso)) {
          ruc = extractRucFromClaveAcceso(claveAcceso);
        }
      }

      if (!ruc) return undefined;
      const owners = await this.repository.findByRuc(ruc);
      return owners.length === 1 ? owners[0] : undefined;
    } catch (error) {
      this.logger.error(
        `No se pudo determinar el dueño de un evento (emisorId=${emisorId}, claveAcceso=${claveAcceso}, emisorRuc=${ruc}): ${(error as Error).message}`,
      );
      return undefined;
    }
  }
}
