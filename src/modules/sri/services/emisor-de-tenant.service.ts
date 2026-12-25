import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { EmisoresRepository } from '../../emisores/emisores.repository';
import { PuntosEmisionRepository } from '../../puntos-emision/puntos-emision.repository';
import type { EmisorDto } from '../dto/common.dto';

/**
 * El bloque `emisor` de un comprobante a partir de la configuración del tenant.
 * Falla si no hay exactamente un emisor y un punto de emisión donde emitir: es
 * un 422 porque el pedido es correcto y sirve tal cual al arreglar la cuenta.
 */
@Injectable()
export class EmisorDeTenantService {
  constructor(
    private readonly emisores: EmisoresRepository,
    private readonly puntos: PuntosEmisionRepository,
  ) {}

  async completar(tenantId: string | null | undefined): Promise<EmisorDto> {
    const emisores = tenantId
      ? await this.emisores.findActivosByTenant(tenantId)
      : [];
    if (emisores.length === 0) {
      throw new UnprocessableEntityException(
        'La API key no tiene un emisor activo: configure uno o envíe `emisor`',
      );
    }
    if (emisores.length > 1) {
      throw new UnprocessableEntityException(
        'Hay varios emisores activos: envíe `emisor`',
      );
    }
    const [emisor] = emisores;

    const puntos = await this.puntos.findActivosByEmisor(emisor.id);
    if (puntos.length === 0) {
      throw new UnprocessableEntityException(
        'El emisor no tiene un punto de emisión activo en un establecimiento activo',
      );
    }
    if (puntos.length > 1) {
      throw new UnprocessableEntityException(
        'El emisor tiene varios puntos de emisión activos: envíe `emisor`',
      );
    }
    const [punto] = puntos;

    return {
      ruc: emisor.ruc,
      razonSocial: emisor.razon_social,
      nombreComercial: emisor.nombre_comercial || undefined,
      dirMatriz: emisor.direccion_matriz,
      dirEstablecimiento: punto.direccion,
      establecimiento: punto.establecimiento,
      puntoEmision: punto.punto_emision,
      obligadoContabilidad: emisor.obligado_contabilidad ? 'SI' : 'NO',
      contribuyenteEspecial: emisor.contribuyente_especial || undefined,
      agenteRetencion: emisor.agente_retencion || undefined,
      contribuyenteRimpe: emisor.contribuyente_rimpe
        ? 'CONTRIBUYENTE RÉGIMEN RIMPE'
        : undefined,
    };
  }
}
