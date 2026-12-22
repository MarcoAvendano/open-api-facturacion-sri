import { Test } from '@nestjs/testing';
import { NotFoundException, BadRequestException } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { WebhooksService } from './webhooks.service';
import { WebhooksRepository } from './webhooks.repository';
import { EventOwnerService } from '../../common/events/event-owner.service';
import { CreateWebhookDto, UpdateWebhookDto } from './dto';

describe('WebhooksService', () => {
  let service: WebhooksService;
  let repository: Record<keyof WebhooksRepository, jest.Mock>;
  let webhookQueue: { add: jest.Mock };
  let resolver: { resolve: jest.Mock };
  const owner = { emisorId: 'emisor-uuid-1', tenantId: 'tenant-uuid-1' };

  const mockWebhookRow = {
    id: 'wh-uuid-1',
    nombre: 'Mi Webhook',
    url: 'https://example.com/webhook',
    eventos: ['comprobante.autorizado', 'comprobante.rechazado'],
    emisor_id: 'emisor-uuid-1',
    secreto: 'whsec_abcdefghijklmnopqrstuvwx',
    activo: true,
    reintentos_max: 3,
    tenant_id: 'tenant-uuid-1',
    created_at: new Date('2026-01-01'),
    updated_at: new Date('2026-01-01'),
  };

  const mockLogRow = {
    id: 'log-uuid-1',
    evento: 'comprobante.autorizado',
    payload: {
      claveAcceso: '1234567890123456789012345678901234567890123456789',
    },
    status_code: 200,
    respuesta: 'OK',
    intento: 1,
    exitoso: true,
    error: null,
    tiempo_respuesta_ms: 150,
    created_at: new Date('2026-01-01'),
  };

  beforeEach(async () => {
    webhookQueue = { add: jest.fn().mockResolvedValue({ id: 'job-1' }) };

    resolver = { resolve: jest.fn().mockResolvedValue(owner) };

    const module = await Test.createTestingModule({
      providers: [
        WebhooksService,
        {
          provide: WebhooksRepository,
          useValue: {
            findMany: jest.fn(),
            findManyByTenant: jest.fn(),
            findById: jest.fn(),
            findSubscribed: jest.fn(),
            create: jest.fn(),
            update: jest.fn(),
            countLogs: jest.fn(),
            findLogs: jest.fn(),
          },
        },
        { provide: EventOwnerService, useValue: resolver },
        {
          provide: getQueueToken('webhook-dispatch'),
          useValue: webhookQueue,
        },
      ],
    }).compile();

    service = module.get(WebhooksService);
    repository = module.get(WebhooksRepository);
  });

  // ─── Event Listeners ───────────────────────────────────────────────────

  describe('handleComprobanteAutorizado', () => {
    it('debe despachar evento comprobante.autorizado con emisorId del payload', async () => {
      const emitSpy = jest.spyOn(service, 'emit').mockResolvedValue(undefined);
      const payload = { claveAcceso: '1234567890', emisorId: 'emisor-uuid-1' };

      await service.handleComprobanteAutorizado(payload);

      expect(emitSpy).toHaveBeenCalledWith(
        'comprobante.autorizado',
        payload,
        'emisor-uuid-1',
      );
    });
  });

  describe('handleComprobanteRechazado', () => {
    it('debe despachar evento comprobante.rechazado con emisorId del payload', async () => {
      const emitSpy = jest.spyOn(service, 'emit').mockResolvedValue(undefined);
      const payload = { claveAcceso: '1234567890', emisorId: 'emisor-uuid-1' };

      await service.handleComprobanteRechazado(payload);

      expect(emitSpy).toHaveBeenCalledWith(
        'comprobante.rechazado',
        payload,
        'emisor-uuid-1',
      );
    });
  });

  // ─── findAll ───────────────────────────────────────────────────────────

  describe('findAll', () => {
    it('debe listar todos los webhooks sin filtro de emisor', async () => {
      repository.findMany.mockResolvedValue([mockWebhookRow] as any);

      const result = await service.findAll();

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('wh-uuid-1');
      expect(result[0].nombre).toBe('Mi Webhook');
      expect(repository.findMany).toHaveBeenCalledWith(undefined);
    });

    it('debe filtrar por emisorId cuando se proporciona', async () => {
      repository.findMany.mockResolvedValue([mockWebhookRow] as any);

      const result = await service.findAll('emisor-uuid-1');

      expect(result).toHaveLength(1);
      expect(repository.findMany).toHaveBeenCalledWith('emisor-uuid-1');
    });
  });

  // ─── findAllByTenant ───────────────────────────────────────────────────

  describe('findAllByTenant', () => {
    it('debe listar webhooks filtrados por tenant', async () => {
      repository.findManyByTenant.mockResolvedValue([mockWebhookRow] as any);

      const result = await service.findAllByTenant('tenant-uuid-1');

      expect(result).toHaveLength(1);
      expect(repository.findManyByTenant).toHaveBeenCalledWith(
        'tenant-uuid-1',
        undefined,
      );
    });

    it('debe filtrar por tenant y emisor cuando ambos se proporcionan', async () => {
      repository.findManyByTenant.mockResolvedValue([mockWebhookRow] as any);

      await service.findAllByTenant('tenant-uuid-1', 'emisor-uuid-1');

      expect(repository.findManyByTenant).toHaveBeenCalledWith(
        'tenant-uuid-1',
        'emisor-uuid-1',
      );
    });
  });

  // ─── findOne ───────────────────────────────────────────────────────────

  describe('findOne', () => {
    it('debe retornar un webhook por ID', async () => {
      repository.findById.mockResolvedValue(mockWebhookRow as any);

      const result = await service.findOne('wh-uuid-1');

      expect(result.id).toBe('wh-uuid-1');
      expect(result.nombre).toBe('Mi Webhook');
    });

    it('debe lanzar NotFoundException si el webhook no existe', async () => {
      repository.findById.mockResolvedValue(undefined);

      await expect(service.findOne('non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── create ────────────────────────────────────────────────────────────

  describe('create', () => {
    const dto: CreateWebhookDto = {
      nombre: 'Nuevo Webhook',
      url: 'https://example.com/hook',
      eventos: ['comprobante.autorizado'],
    };

    it('debe crear un webhook y retornar con secreto visible', async () => {
      repository.create.mockResolvedValue(mockWebhookRow as any);

      const result = await service.create(dto, 'tenant-uuid-1');

      expect(result.id).toBe('wh-uuid-1');
      expect(result.secreto).toMatch(/^whsec_[a-f0-9]+$/);
      expect(repository.create).toHaveBeenCalledWith({
        nombre: 'Nuevo Webhook',
        url: 'https://example.com/hook',
        eventos: ['comprobante.autorizado'],
        emisor_id: null,
        secreto: result.secreto,
        reintentos_max: 3,
        tenant_id: 'tenant-uuid-1',
      });
    });

    it('debe usar reintentosMax por defecto 3 si no se especifica', async () => {
      repository.create.mockResolvedValue(mockWebhookRow as any);

      await service.create(dto);

      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({ reintentos_max: 3 }),
      );
    });

    it('debe usar reintentosMax del DTO si se especifica', async () => {
      repository.create.mockResolvedValue(mockWebhookRow as any);

      const dtoWithRetries = { ...dto, reintentosMax: 5 };
      await service.create(dtoWithRetries);

      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({ reintentos_max: 5 }),
      );
    });

    it('debe enmascarar el secreto en mapToResponse pero retornarlo visible en create', async () => {
      repository.create.mockResolvedValue(mockWebhookRow as any);

      const result = await service.create(dto);

      // create retorna secreto visible (no enmascarado)
      expect(result.secreto).toMatch(/^whsec_/);
      expect(result.secreto).not.toContain('*');
    });
  });

  // ─── update ────────────────────────────────────────────────────────────

  describe('update', () => {
    const dto: UpdateWebhookDto = {
      nombre: 'Webhook Actualizado',
      url: 'https://example.com/updated',
    };

    it('debe actualizar campos proporcionados', async () => {
      repository.findById.mockResolvedValue(mockWebhookRow as any);
      repository.update.mockResolvedValue({
        ...mockWebhookRow,
        nombre: 'Webhook Actualizado',
      } as any);

      const result = await service.update('wh-uuid-1', dto);

      expect(result.nombre).toBe('Webhook Actualizado');
      expect(repository.update).toHaveBeenCalledWith('wh-uuid-1', {
        nombre: 'Webhook Actualizado',
        url: 'https://example.com/updated',
      });
    });

    it('debe actualizar solo activo', async () => {
      repository.findById.mockResolvedValue(mockWebhookRow as any);
      repository.update.mockResolvedValue({
        ...mockWebhookRow,
        activo: false,
      } as any);

      const result = await service.update('wh-uuid-1', { activo: false });

      expect(result.activo).toBe(false);
    });

    it('debe retornar findOne sin UPDATE si no hay campos para actualizar', async () => {
      repository.findById.mockResolvedValue(mockWebhookRow as any);

      const result = await service.update('wh-uuid-1', {});

      expect(result.id).toBe('wh-uuid-1');
      // Se llama a findOne dos veces (validación inicial + retorno sin UPDATE), no se ejecuta UPDATE
      expect(repository.findById).toHaveBeenCalledTimes(2);
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('debe lanzar NotFoundException si el webhook no existe', async () => {
      repository.findById.mockResolvedValue(undefined);

      await expect(service.update('non-existent', dto)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── delete ────────────────────────────────────────────────────────────

  describe('delete', () => {
    it('debe inactivar un webhook activo (soft delete)', async () => {
      repository.findById.mockResolvedValue(mockWebhookRow as any);
      repository.update.mockResolvedValue({
        ...mockWebhookRow,
        activo: false,
      } as any);

      const result = await service.delete('wh-uuid-1');

      expect(result.activo).toBe(false);
      expect(repository.update).toHaveBeenCalledWith('wh-uuid-1', {
        activo: false,
      });
    });

    it('debe lanzar BadRequestException si el webhook ya está inactivo', async () => {
      repository.findById.mockResolvedValue({
        ...mockWebhookRow,
        activo: false,
      } as any);

      await expect(service.delete('wh-uuid-1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe lanzar NotFoundException si el webhook no existe', async () => {
      repository.findById.mockResolvedValue(undefined);

      await expect(service.delete('non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── regenerateSecret ──────────────────────────────────────────────────

  describe('regenerateSecret', () => {
    it('debe regenerar el secreto y retornarlo visible', async () => {
      repository.findById.mockResolvedValue(mockWebhookRow as any);
      repository.update.mockResolvedValue(mockWebhookRow as any);

      const result = await service.regenerateSecret('wh-uuid-1');

      expect(result.secreto).toMatch(/^whsec_[a-f0-9]+$/);
      expect(repository.update).toHaveBeenCalledWith('wh-uuid-1', {
        secreto: result.secreto,
      });
    });

    it('debe lanzar NotFoundException si el webhook no existe', async () => {
      repository.findById.mockResolvedValue(undefined);

      await expect(service.regenerateSecret('non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── getLogs ───────────────────────────────────────────────────────────

  describe('getLogs', () => {
    it('debe retornar logs paginados', async () => {
      repository.findById.mockResolvedValue(mockWebhookRow as any);
      repository.countLogs.mockResolvedValue(25);
      repository.findLogs.mockResolvedValue([mockLogRow] as any);

      const result = await service.getLogs('wh-uuid-1', 1, 50);

      expect(result.total).toBe(25);
      expect(result.page).toBe(1);
      expect(result.totalPages).toBe(1);
      expect(result.data).toHaveLength(1);
      expect(result.data[0].evento).toBe('comprobante.autorizado');
    });

    it('debe limitar limit a 100 máximo', async () => {
      repository.findById.mockResolvedValue(mockWebhookRow as any);
      repository.countLogs.mockResolvedValue(0);
      repository.findLogs.mockResolvedValue([]);

      await service.getLogs('wh-uuid-1', 1, 200);

      // Verificar que el LIMIT en la query usa 100, no 200
      expect(repository.findLogs).toHaveBeenCalledWith('wh-uuid-1', 100, 0);
    });

    it('debe calcular totalPages correctamente con múltiples páginas', async () => {
      repository.findById.mockResolvedValue(mockWebhookRow as any);
      repository.countLogs.mockResolvedValue(150);
      repository.findLogs.mockResolvedValue([]);

      const result = await service.getLogs('wh-uuid-1', 1, 50);

      expect(result.totalPages).toBe(3);
    });

    it('debe lanzar NotFoundException si el webhook no existe', async () => {
      repository.findById.mockResolvedValue(undefined);

      await expect(service.getLogs('non-existent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ─── emit (BullMQ dispatch) ────────────────────────────────────────────

  describe('emit', () => {
    it('debe encolar jobs en BullMQ para webhooks suscritos', async () => {
      const configs = [
        {
          id: 'wh-1',
          url: 'https://a.com/hook',
          secreto: 'sec1',
          reintentos_max: 3,
        },
        {
          id: 'wh-2',
          url: 'https://b.com/hook',
          secreto: 'sec2',
          reintentos_max: 5,
        },
      ];
      repository.findSubscribed.mockResolvedValue(configs as any);

      await service.emit(
        'comprobante.autorizado',
        { claveAcceso: '123' },
        'emisor-uuid-1',
      );

      expect(webhookQueue.add).toHaveBeenCalledTimes(2);
      expect(webhookQueue.add).toHaveBeenCalledWith(
        'webhook-comprobante.autorizado',
        expect.objectContaining({
          configId: 'wh-1',
          url: 'https://a.com/hook',
          evento: 'comprobante.autorizado',
        }),
        expect.objectContaining({
          attempts: 3,
          backoff: { type: 'exponential', delay: 3000 },
        }),
      );
    });

    it('debe usar attempts=5 por defecto si reintentos_max es null', async () => {
      repository.findSubscribed.mockResolvedValue([
        {
          id: 'wh-1',
          url: 'https://a.com/hook',
          secreto: 'sec1',
          reintentos_max: null,
        },
      ]);

      await service.emit('comprobante.rechazado', { claveAcceso: '456' });

      expect(webhookQueue.add).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Object),
        expect.objectContaining({ attempts: 5 }),
      );
    });

    it('no debe encolar nada si no hay webhooks suscritos', async () => {
      repository.findSubscribed.mockResolvedValue([]);

      await service.emit('comprobante.creado', { claveAcceso: '789' });

      expect(webhookQueue.add).not.toHaveBeenCalled();
    });

    it('debe filtrar por emisorId cuando se proporciona', async () => {
      repository.findSubscribed.mockResolvedValue([]);

      await service.emit(
        'comprobante.autorizado',
        { data: 'test' },
        'emisor-uuid-1',
      );

      expect(resolver.resolve).toHaveBeenCalledWith({
        data: 'test',
        emisorId: 'emisor-uuid-1',
      });
      expect(repository.findSubscribed).toHaveBeenCalledWith(
        'comprobante.autorizado',
        owner,
      );
    });
  });

  // ─── Helpers privados (indirectamente via respuestas) ──────────────────

  describe('maskSecret (indirecto)', () => {
    it('debe enmascarar el secreto en respuestas de findAll', async () => {
      repository.findMany.mockResolvedValue([mockWebhookRow] as any);

      const result = await service.findAll();

      // El secreto debe estar enmascarado (contiene *)
      expect(result[0].secreto).toContain('*');
      expect(result[0].secreto).not.toBe(mockWebhookRow.secreto);
    });

    it('debe enmascarar el secreto en respuestas de findOne', async () => {
      repository.findById.mockResolvedValue(mockWebhookRow as any);

      const result = await service.findOne('wh-uuid-1');

      expect(result.secreto).toContain('*');
    });
  });

  describe('mapLogToResponse (indirecto)', () => {
    it('debe mapear correctamente los campos de log', async () => {
      repository.findById.mockResolvedValue(mockWebhookRow as any);
      repository.countLogs.mockResolvedValue(1);
      repository.findLogs.mockResolvedValue([mockLogRow] as any);

      const result = await service.getLogs('wh-uuid-1');

      expect(result.data[0].statusCode).toBe(200);
      expect(result.data[0].exitoso).toBe(true);
      expect(result.data[0].intento).toBe(1);
      expect(result.data[0].tiempoRespuestaMs).toBe(150);
      expect(result.data[0].createdAt).toBe('2026-01-01T00:00:00.000Z');
    });
  });
});
