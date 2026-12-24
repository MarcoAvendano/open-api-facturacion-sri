import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { FacturaService } from '../services/factura.service';
import { NotaCreditoService } from '../services/nota-credito.service';
import { NotaDebitoService } from '../services/nota-debito.service';
import { RetencionService } from '../services/retencion.service';
import { GuiaRemisionService } from '../services/guia-remision.service';
import type { ContextoEmision } from '../interfaces/contexto-emision';
import { ReferenciaExternaService } from '../referencias/referencia-externa.service';

@Processor('sri-emision')
export class SriEmisionProcessor extends WorkerHost {
  private readonly logger = new Logger(SriEmisionProcessor.name);

  constructor(
    private readonly facturaService: FacturaService,
    private readonly notaCreditoService: NotaCreditoService,
    private readonly notaDebitoService: NotaDebitoService,
    private readonly retencionService: RetencionService,
    private readonly guiaRemisionService: GuiaRemisionService,
    private readonly referencias: ReferenciaExternaService,
  ) {
    super();
  }

  async process(job: Job): Promise<any> {
    const { tipo, dto, contexto } = job.data;
    // Los trabajos sin contexto son los de siempre
    const extra: [ContextoEmision?] = contexto
      ? [contexto as ContextoEmision]
      : [];
    this.logger.log(
      `Procesando emisión asíncrona de ${tipo} - Job ID: ${job.id}`,
    );

    const reserva = (contexto as ContextoEmision | undefined)?.reserva;

    try {
      // Un intento anterior pudo enviar: entonces no se emite otra vez
      const previo = reserva && (await this.referencias.yaEnviado(reserva));
      if (previo) return previo;

      switch (tipo) {
        case 'FACTURA':
          return await this.facturaService.emitirFactura(dto, ...extra);
        case 'NOTA_CREDITO':
          return await this.notaCreditoService.emitirNotaCredito(dto, ...extra);
        case 'NOTA_DEBITO':
          return await this.notaDebitoService.emitirNotaDebito(dto, ...extra);
        case 'RETENCION':
          return await this.retencionService.emitirRetencion(dto, ...extra);
        case 'GUIA_REMISION':
          return await this.guiaRemisionService.emitirGuiaRemision(
            dto,
            ...extra,
          );
        default:
          throw new Error(`Tipo de comprobante no soportado: ${tipo}`);
      }
    } catch (error: any) {
      this.logger.error(
        `Error procesando job ${job.id} de tipo ${tipo}: ${error.message}`,
        error.stack,
      );
      // Mientras queden intentos la reserva se conserva
      if (reserva && job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
        await this.referencias.liberar(reserva);
      }
      throw error;
    }
  }
}
