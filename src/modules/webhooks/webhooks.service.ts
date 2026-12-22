import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import type {
  WebhookConfigsSelect,
  WebhookConfigsUpdate,
} from '../../database/schema';
import { WebhooksRepository, type WebhookLog } from './webhooks.repository';
import { EventOwnerService } from '../../common/events/event-owner.service';
import {
  CreateWebhookDto,
  UpdateWebhookDto,
  WebhookResponseDto,
  WebhookLogResponseDto,
  WebhookEvent,
} from './dto';
import { WebhookJobData } from './webhook.processor';

@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    private readonly repository: WebhooksRepository,
    private readonly eventOwner: EventOwnerService,
    @InjectQueue('webhook-dispatch') private readonly webhookQueue: Queue,
  ) {}

  // =====================
  // Event Listeners
  // =====================

  @OnEvent('comprobante.autorizado')
  async handleComprobanteAutorizado(payload: any) {
    this.logger.log(
      `Evento comprobante.autorizado recibido para ${payload.claveAcceso}`,
    );
    await this.emit(
      'comprobante.autorizado' as WebhookEvent,
      payload,
      payload.emisorId,
    );
  }

  @OnEvent('comprobante.rechazado')
  async handleComprobanteRechazado(payload: any) {
    this.logger.log(
      `Evento comprobante.rechazado recibido para ${payload.claveAcceso}`,
    );
    await this.emit(
      'comprobante.rechazado' as WebhookEvent,
      payload,
      payload.emisorId,
    );
  }

  @OnEvent('comprobante.persistencia_fallida')
  async handleComprobantePersistenciaFallida(payload: any) {
    this.logger.warn(
      `Evento comprobante.persistencia_fallida recibido para ${payload.claveAcceso}`,
    );
    await this.emit(
      'comprobante.persistencia_fallida' as WebhookEvent,
      payload,
      payload.emisorId,
    );
  }

  @OnEvent('comprobante.anulado')
  async handleComprobanteAnulado(payload: any) {
    this.logger.log(
      `Evento comprobante.anulado recibido para ${payload.claveAcceso}`,
    );
    await this.emit(
      'comprobante.anulado' as WebhookEvent,
      payload,
      payload.emisorId,
    );
  }

  // =====================
  // CRUD Operations
  // =====================

  async findAll(emisorId?: string): Promise<WebhookResponseDto[]> {
    const rows = await this.repository.findMany(emisorId);
    return rows.map((row) => this.mapToResponse(row));
  }

  /**
   * Listado filtrado por tenant — previene fuga de datos multi-tenant
   */
  async findAllByTenant(
    tenantId: string,
    emisorId?: string,
  ): Promise<WebhookResponseDto[]> {
    const rows = await this.repository.findManyByTenant(tenantId, emisorId);
    return rows.map((row) => this.mapToResponse(row));
  }

  /** Tenant dueño del webhook, para validar el acceso. */
  async findOwner(id: string) {
    return this.repository.findOwner(id);
  }

  async findOne(id: string): Promise<WebhookResponseDto> {
    const webhook = await this.repository.findById(id);

    if (!webhook) {
      throw new NotFoundException(`Webhook con ID ${id} no encontrado`);
    }

    return this.mapToResponse(webhook);
  }

  async create(
    dto: CreateWebhookDto,
    tenantId?: string,
  ): Promise<WebhookResponseDto> {
    const secreto = this.generateSecret();

    const webhook = await this.repository.create({
      nombre: dto.nombre,
      url: dto.url,
      eventos: dto.eventos,
      emisor_id: dto.emisorId || null,
      secreto,
      reintentos_max: dto.reintentosMax || 3,
      tenant_id: tenantId || null,
    });

    this.logger.log(`Webhook creado: ${dto.nombre} -> ${dto.url}`);
    return { ...this.mapToResponse(webhook), secreto };
  }

  async update(id: string, dto: UpdateWebhookDto): Promise<WebhookResponseDto> {
    await this.findOne(id);

    const changes: WebhookConfigsUpdate = {
      nombre: dto.nombre,
      url: dto.url,
      eventos: dto.eventos,
      activo: dto.activo,
      reintentos_max: dto.reintentosMax,
    };

    if (Object.values(changes).every((value) => value === undefined)) {
      return this.findOne(id);
    }

    const updated = await this.repository.update(id, changes);

    this.logger.log(`Webhook actualizado: ${id}`);
    return this.mapToResponse(updated!);
  }

  async delete(id: string): Promise<WebhookResponseDto> {
    const webhook = await this.findOne(id);

    // El recurso existe pero está inactivo — 400, no 404
    if (!webhook.activo) {
      throw new BadRequestException('El webhook ya se encuentra inactivo');
    }

    const updated = await this.repository.update(id, { activo: false });

    this.logger.log(`Webhook inactivado: ${id}`);
    return this.mapToResponse(updated!);
  }

  async regenerateSecret(id: string): Promise<WebhookResponseDto> {
    await this.findOne(id);
    const newSecret = this.generateSecret();

    const updated = await this.repository.update(id, { secreto: newSecret });

    this.logger.log(`Secreto regenerado para webhook: ${id}`);
    return { ...this.mapToResponse(updated!), secreto: newSecret };
  }

  // Paginación completa para logs de webhooks
  async getLogs(
    id: string,
    page = 1,
    limit = 50,
  ): Promise<{
    data: WebhookLogResponseDto[];
    total: number;
    page: number;
    totalPages: number;
  }> {
    await this.findOne(id);

    if (limit > 100) limit = 100; // tope máximo para evitar queries pesados
    const offset = (page - 1) * limit;

    const [total, logs] = await Promise.all([
      this.repository.countLogs(id),
      this.repository.findLogs(id, limit, offset),
    ]);

    const totalPages = Math.ceil(total / limit);

    return {
      data: logs.map((row) => this.mapLogToResponse(row)),
      total,
      page,
      totalPages,
    };
  }

  // =====================
  // Event Dispatching (BullMQ-based)
  // =====================

  /**
   * Despacha webhooks a la cola BullMQ en vez de usar setTimeout.
   * BullMQ gestiona reintentos con backoff exponencial nativo.
   */
  async emit(
    evento: WebhookEvent,
    payload: Record<string, unknown>,
    emisorId?: string,
  ): Promise<void> {
    // Solo se entrega a quien pueda ver al dueño del evento
    const owner = await this.eventOwner.resolve({
      ...payload,
      emisorId: emisorId ?? payload.emisorId,
    });
    const configs = await this.repository.findSubscribed(evento, owner);

    if (configs.length === 0) {
      return; // No hay webhooks suscritos
    }

    this.logger.log(
      `Encolando evento ${evento} a ${configs.length} webhook(s)`,
    );

    // Encolar cada webhook como job de BullMQ
    for (const config of configs) {
      const jobData: WebhookJobData = {
        configId: config.id,
        url: config.url,
        secreto: config.secreto,
        evento,
        payload,
      };

      await this.webhookQueue.add(`webhook-${evento}`, jobData, {
        attempts: config.reintentos_max || 5,
        backoff: {
          type: 'exponential',
          delay: 3000,
        },
      });
    }
  }

  // =====================
  // Helpers
  // =====================

  private generateSecret(): string {
    const crypto = require('crypto') as typeof import('crypto');
    return 'whsec_' + crypto.randomBytes(24).toString('hex');
  }

  private maskSecret(secret: string): string {
    if (!secret || secret.length < 12) return '***';
    return `${secret.substring(0, 8)}${'*'.repeat(8)}${secret.substring(secret.length - 4)}`;
  }

  private mapToResponse(row: WebhookConfigsSelect): WebhookResponseDto {
    return {
      id: row.id,
      nombre: row.nombre,
      url: row.url,
      eventos: row.eventos,
      emisorId: row.emisor_id as string,
      secreto: this.maskSecret(row.secreto),
      activo: row.activo as boolean,
      reintentosMax: row.reintentos_max as number,
      createdAt: row.created_at?.toISOString() as string,
      updatedAt: row.updated_at?.toISOString() as string,
    };
  }

  private mapLogToResponse(row: WebhookLog): WebhookLogResponseDto {
    return {
      id: row.id,
      evento: row.evento,
      payload: row.payload,
      statusCode: row.status_code as number,
      respuesta: row.respuesta as string,
      intento: row.intento as number,
      exitoso: row.exitoso as boolean,
      error: row.error as string,
      tiempoRespuestaMs: row.tiempo_respuesta_ms as number,
      createdAt: row.created_at?.toISOString() as string,
    };
  }
}
