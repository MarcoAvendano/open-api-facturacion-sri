// Jest mocks are plain functions, so passing them unbound is safe
/* eslint-disable @typescript-eslint/unbound-method */
import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { GuiaRemisionService } from './guia-remision.service';
import { ClaveAccesoService } from './clave-acceso.service';
import { XmlBuilderService } from './xml-builder.service';
import { XmlSignerService } from './xml-signer.service';
import { SriSoapClient } from './sri-soap.client';
import { SriRepositoryService } from './sri-repository.service';
import { XmlStorageService } from './xml-storage.service';
import { SriBaseService } from './sri-base.service';
import { IdentificacionValidatorService } from './identificacion-validator.service';
import { ConfigService } from '@nestjs/config';
import { CatalogoValidatorService } from './catalogo-validator.service';
import { CreateGuiaRemisionDto } from '../dto';
import { TipoIdentificacion, Ambiente } from '../constants';
import { ReferenciaExternaService } from '../referencias/referencia-externa.service';

/**
 * Tests unitarios para GuiaRemisionService.emitirGuiaRemision
 * Cubre validación de transportista, destinatarios, firma, envío SRI y persistencia
 */
describe('GuiaRemisionService — Emisión', () => {
  let service: GuiaRemisionService;
  let claveAccesoService: jest.Mocked<ClaveAccesoService>;
  let xmlBuilderService: jest.Mocked<XmlBuilderService>;
  let xmlSignerService: jest.Mocked<XmlSignerService>;
  let sriSoapClient: jest.Mocked<SriSoapClient>;
  let repository: jest.Mocked<SriRepositoryService>;
  let xmlStorage: jest.Mocked<XmlStorageService>;
  let base: jest.Mocked<SriBaseService>;
  let eventEmitter: jest.Mocked<EventEmitter2>;
  let catalogoValidator: jest.Mocked<CatalogoValidatorService>;

  const mockTx = {};

  const PROVEEDOR_RUC = '1790012345001';
  // Transaction boundaries, to tell which calls ran inside one
  const tx = { begin: jest.fn(), commit: jest.fn(), rollback: jest.fn() };

  const mockEmisor = {
    id: 'emisor-uuid-1',
    tenant_id: 'tenant-1',
    ruc: '0924383631001',
    razon_social: 'Empresa Test S.A.',
    estado: 'ACTIVO',
    ambiente: 1,
    tiene_p12: true,
    certificado_nombre: 'cert.p12',
    tiene_password: true,
  };

  const mockPuntoEmision = {
    punto_emision_id: 'pe-uuid-1',
    establecimiento_id: 'est-uuid-1',
    codigo: '001',
    descripcion: 'Punto de venta 1',
    activo: true,
  };

  function createValidDto(): CreateGuiaRemisionDto {
    return {
      fechaIniTransporte: '07/02/2026',
      fechaFinTransporte: '10/02/2026',
      emisor: {
        ruc: '0924383631001',
        razonSocial: 'Empresa Test S.A.',
        dirMatriz: 'Av. Amazonas 123, Quito',
        establecimiento: '001',
        puntoEmision: '001',
        obligadoContabilidad: 'SI',
      },
      dirPartida: 'Bodega Central, Quito',
      rucTransportista: '0924383631001',
      tipoIdentificacionTransportista: TipoIdentificacion.RUC,
      razonSocialTransportista: 'Transportes Rápidos S.A.',
      placa: 'ABC123',
      destinatarios: [
        {
          tipoIdentificacionDestinatario: '05',
          identificacionDestinatario: '1710034065',
          razonSocialDestinatario: 'Juan Pérez',
          dirDestinatario: 'Av. Amazonas 456, Guayaquil',
          motivoTraslado: 'Venta',
          detalles: [
            {
              codigoInterno: 'PROD001',
              descripcion: 'Producto terminado',
              cantidad: 10,
            },
          ],
        },
      ],
    } as any as CreateGuiaRemisionDto;
  }

  /** Names of the collaborator calls, in the order they happened */
  function steps(): string[] {
    const tracked: [string, unknown][] = [
      ['begin', tx.begin],
      ['commit', tx.commit],
      ['rollback', tx.rollback],
      ['findEmisorByRuc', repository.findEmisorByRuc],
      ['findPuntoEmision', repository.findPuntoEmision],
      ['getNextSecuencial', repository.getNextSecuencial],
      ['createComprobante', repository.createComprobante],
      ['saveXml', repository.saveXml],
      ['createInfoAdicional', repository.createInfoAdicional],
      ['createDestinatarioGuia', repository.createDestinatarioGuia],
      ['createDetalleGuia', repository.createDetalleGuia],
      ['generate', claveAccesoService.generate],
      ['build', xmlBuilderService.buildGuiaRemision],
      ['sign', xmlSignerService.signXmlForEmisor],
      ['send', sriSoapClient.enviarYAutorizar],
      ['saveAllXmls', xmlStorage.saveAllXmls],
      ['emit', eventEmitter.emit],
    ];
    return tracked
      .flatMap(([name, mock]) =>
        (mock as jest.Mock).mock.invocationCallOrder.map((at) => ({
          at,
          name,
        })),
      )
      .sort((a, b) => a.at - b.at)
      .map((step) => step.name);
  }

  /** Every write of the comprobante must use the transaction */
  function expectWritesOnTx(): void {
    for (const write of [
      repository.createComprobante,
      repository.createInfoAdicional,
      repository.saveXml,
      repository.createDestinatarioGuia,
      repository.createDetalleGuia,
    ]) {
      const { calls } = (write as unknown as jest.Mock<unknown, unknown[]>)
        .mock;
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) expect(call[call.length - 1]).toBe(mockTx);
    }
  }

  function expectNothingIssued(): void {
    expect(xmlSignerService.signXmlForEmisor).not.toHaveBeenCalled();
    expect(sriSoapClient.enviarYAutorizar).not.toHaveBeenCalled();
    expect(repository.createComprobante).not.toHaveBeenCalled();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        { provide: ReferenciaExternaService, useValue: {} },
        GuiaRemisionService,
        {
          provide: ClaveAccesoService,
          useValue: {
            generate: jest
              .fn()
              .mockReturnValue(
                '0702202606092438363100110010010000000161245294016',
              ),
          },
        },
        {
          provide: XmlBuilderService,
          useValue: {
            buildGuiaRemision: jest
              .fn()
              .mockReturnValue('<guiaRemision>xml</guiaRemision>'),
          },
        },
        {
          provide: XmlSignerService,
          useValue: {
            signXmlForEmisor: jest
              .fn()
              .mockResolvedValue('<guiaRemision>signed</guiaRemision>'),
          },
        },
        {
          provide: SriSoapClient,
          useValue: {
            enviarYAutorizar: jest.fn(),
            validarComprobante: jest.fn(),
            autorizarComprobante: jest.fn(),
          },
        },
        {
          provide: SriRepositoryService,
          useValue: {
            findProveedorRuc: jest.fn().mockResolvedValue(PROVEEDOR_RUC),
            findEmisorByRuc: jest.fn().mockResolvedValue(mockEmisor),
            findPuntoEmision: jest.fn().mockResolvedValue(mockPuntoEmision),
            executeInTransaction: jest.fn(),
            getNextSecuencial: jest.fn().mockResolvedValue('000000016'),
            createComprobante: jest
              .fn()
              .mockResolvedValue({ id: 'comp-uuid-1' }),
            createInfoAdicional: jest
              .fn()
              .mockResolvedValue([{ id: 'info-uuid-1' }]),
            saveXml: jest.fn().mockResolvedValue(undefined),
            createDestinatarioGuia: jest
              .fn()
              .mockResolvedValue({ id: 'row-uuid-1' }),
            createDetalleGuia: jest
              .fn()
              .mockResolvedValue({ id: 'row-uuid-1' }),
          },
        },
        {
          provide: XmlStorageService,
          useValue: {
            saveAllXmls: jest.fn().mockReturnValue({
              sinFirmaPath: undefined,
              firmadoPath: '/xmls/firmado/test.xml',
              autorizadoPath: undefined,
            }),
            saveXml: jest.fn(),
            readXml: jest.fn(),
          },
        },
        // Real validations and RUC injection; only their I/O is replaced
        SriBaseService,
        IdentificacionValidatorService,
        {
          provide: CatalogoValidatorService,
          useValue: {
            validateTipoIdentificacion: jest
              .fn()
              .mockResolvedValue({ valid: true }),
            validateImpuestos: jest
              .fn()
              .mockResolvedValue({ valid: true, errors: [] }),
            validateRetenciones: jest
              .fn()
              .mockResolvedValue({ valid: true, errors: [] }),
            validateFormasPago: jest
              .fn()
              .mockResolvedValue({ valid: true, errors: [] }),
            validateDocumentoSustento: jest
              .fn()
              .mockResolvedValue({ valid: true }),
          },
        },
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue('development') },
        },
        {
          provide: EventEmitter2,
          useValue: { emit: jest.fn() },
        },
      ],
    }).compile();

    service = module.get(GuiaRemisionService);
    claveAccesoService = module.get(ClaveAccesoService);
    xmlBuilderService = module.get(XmlBuilderService);
    xmlSignerService = module.get(XmlSignerService);
    sriSoapClient = module.get(SriSoapClient);
    repository = module.get(SriRepositoryService);
    xmlStorage = module.get(XmlStorageService);
    base = module.get(SriBaseService);
    jest.spyOn(base, 'validarIdentificacion');
    jest.spyOn(base, 'getDefaultAmbiente');
    eventEmitter = module.get(EventEmitter2);
    catalogoValidator = module.get(CatalogoValidatorService);
    repository.executeInTransaction.mockImplementation(
      async (fn: (client: unknown) => Promise<never>) => {
        tx.begin();
        try {
          const value = await fn(mockTx);
          tx.commit();
          return value;
        } catch (error) {
          tx.rollback();
          throw error;
        }
      },
    );
  });

  // ==========================================
  // U-GR-01: Emisión exitosa — SRI autoriza
  // ==========================================
  it('U-GR-01: Emisión exitosa retorna GuiaRemisionResponseDto con success=true', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202606092438363100110010010000000161245294016',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      xmlAutorizado: '<guiaRemision>autorizado</guiaRemision>',
      mensajes: [],
    });

    const dto = createValidDto();
    dto.ambiente = Ambiente.PRODUCCION;

    const result = await service.emitirGuiaRemision(dto);

    expect(result.success).toBe(true);
    expect(result.estado).toBe('AUTORIZADO');
    expect(result.claveAcceso).toHaveLength(49);
    expect(result.fechaAutorizacion).toBeDefined();

    expect(steps()).toEqual([
      'findEmisorByRuc',
      'findPuntoEmision',
      'getNextSecuencial',
      'generate',
      'build',
      'sign',
      'send',
      'begin',
      'createComprobante',
      'createDestinatarioGuia',
      'createDetalleGuia',
      'saveAllXmls',
      'saveXml',
      'createInfoAdicional',
      'commit',
      'emit',
    ]);
    expectWritesOnTx();
    expect(repository.getNextSecuencial.mock.calls[0].slice(0, 3)).toEqual([
      'pe-uuid-1',
      '06',
      Ambiente.PRODUCCION,
    ]);
    expect(claveAccesoService.generate).toHaveBeenCalledWith(
      expect.objectContaining({ secuencial: '000000016' }),
    );
    expect(xmlSignerService.signXmlForEmisor).toHaveBeenCalledWith(
      '<guiaRemision>xml</guiaRemision>',
      '0924383631001',
    );
    expect(sriSoapClient.enviarYAutorizar).toHaveBeenCalledWith(
      '<guiaRemision>signed</guiaRemision>',
      '0702202606092438363100110010010000000161245294016',
    );
    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({
        emisor_id: 'emisor-uuid-1',
        punto_emision_id: 'pe-uuid-1',
        tipo_comprobante: '06',
        secuencial: '000000016',
        clave_acceso: '0702202606092438363100110010010000000161245294016',
        fecha_emision: '2026-02-07',
        estado: 'AUTORIZADO',
      }),
      mockTx,
    );
    expect(repository.saveXml).toHaveBeenCalledWith(
      {
        comprobante_id: 'comp-uuid-1',
        xml_firmado_path: '/xmls/firmado/test.xml',
        xml_autorizado_path: undefined,
      },
      mockTx,
    );
    expect(repository.createDestinatarioGuia.mock.calls).toEqual([
      [
        expect.objectContaining({
          comprobante_id: 'comp-uuid-1',
          identificacion_destinatario: '1710034065',
          motivo_traslado: 'Venta',
        }),
        mockTx,
      ],
    ]);
    expect(repository.createDetalleGuia.mock.calls).toEqual([
      [
        {
          destinatario_id: 'row-uuid-1',
          codigo_interno: 'PROD001',
          codigo_adicional: undefined,
          descripcion: 'Producto terminado',
          cantidad: 10,
        },
        mockTx,
      ],
    ]);
  });

  // ==========================================
  // Aviso del resultado (webhooks y tiempo real)
  // ==========================================
  it('avisa la autorización una vez, después de guardar', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: 'c',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    await service.emitirGuiaRemision({ ...createValidDto(), secuencial: '16' });

    expect(eventEmitter.emit.mock.calls).toEqual([
      [
        'comprobante.autorizado',
        {
          emisorId: 'emisor-uuid-1',
          claveAcceso: claveAccesoService.generate.mock.results[0]
            .value as string,
          tipoComprobante: '06',
          secuencial: '000000016',
          fechaAutorizacion: '2026-02-07T12:00:00Z',
          numeroAutorizacion: '1234567890',
        },
      ],
    ]);
    expect(tx.commit.mock.invocationCallOrder[0]).toBeLessThan(
      eventEmitter.emit.mock.invocationCallOrder[0],
    );
  });

  it.each(['RECHAZADO', 'DEVUELTA', 'NO AUTORIZADO'])(
    'avisa el rechazo (%s)',
    async (estado) => {
      const mensajes = [
        { identificador: '1', mensaje: 'Inválido', tipo: 'ERROR' },
      ];
      sriSoapClient.enviarYAutorizar.mockResolvedValue({
        success: false,
        claveAcceso: 'c',
        estado,
        mensajes,
      } as any);

      await service.emitirGuiaRemision(createValidDto());

      expect(eventEmitter.emit.mock.calls).toEqual([
        [
          'comprobante.rechazado',
          {
            emisorId: 'emisor-uuid-1',
            claveAcceso: claveAccesoService.generate.mock.results[0]
              .value as string,
            tipoComprobante: '06',
            estado,
            mensajes,
          },
        ],
      ]);
    },
  );

  it('no avisa mientras el SRI lo tiene en proceso', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: false,
      claveAcceso: 'c',
      estado: 'EN PROCESO',
      mensajes: [],
    } as any);

    await service.emitirGuiaRemision(createValidDto());

    expect(tx.commit).toHaveBeenCalledTimes(1);
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  // ==========================================
  // U-GR-02: SRI devuelve comprobante (DEVUELTA)
  // ==========================================
  it('U-GR-02: SRI devuelve comprobante → estado=DEVUELTA', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: false,
      claveAcceso: '0702202606092438363100110010010000000161245294016',
      estado: 'DEVUELTA',
      mensajes: [
        { identificador: 'ERROR_1', mensaje: 'Campo inválido', tipo: 'ERROR' },
      ],
    });

    const result = await service.emitirGuiaRemision(createValidDto());

    expect(result.success).toBe(false);
    expect(result.estado).toBe('DEVUELTA');
    expect(result.mensajes).toHaveLength(1);

    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({ estado: 'DEVUELTA', estado_sri: 'DEVUELTA' }),
      mockTx,
    );
    expect(tx.commit).toHaveBeenCalledTimes(1);
  });

  // ==========================================
  // U-GR-03: SRI rechaza comprobante (RECHAZADO)
  // ==========================================
  it('U-GR-03: SRI rechaza → estado=RECHAZADO', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: false,
      claveAcceso: '0702202606092438363100110010010000000161245294016',
      estado: 'RECHAZADO',
      mensajes: [
        { identificador: 'ERROR_2', mensaje: 'Firma inválida', tipo: 'ERROR' },
      ],
    });

    const result = await service.emitirGuiaRemision(createValidDto());

    expect(result.success).toBe(false);
    expect(result.estado).toBe('RECHAZADO');

    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({ estado: 'RECHAZADO', estado_sri: 'RECHAZADO' }),
      mockTx,
    );
    expect(tx.commit).toHaveBeenCalledTimes(1);
  });

  // ==========================================
  // U-GR-04: Emisor no encontrado
  // ==========================================
  it('U-GR-04: Emisor no encontrado → lanza error', async () => {
    repository.findEmisorByRuc.mockResolvedValue(null as any);

    const error = service.emitirGuiaRemision(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow('auto-generar secuencial');
    expectNothingIssued();
  });

  // ==========================================
  // U-GR-05: Emisor sin certificado P12
  // ==========================================
  it('U-GR-05: Emisor sin certificado P12 → lanza BadRequestException', async () => {
    repository.findEmisorByRuc.mockResolvedValue({
      ...mockEmisor,
      tiene_p12: false,
    } as any);

    const error = service.emitirGuiaRemision(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow('no tiene certificado P12');
    expectNothingIssued();
  });

  // ==========================================
  // U-GR-06: Punto de emisión no encontrado
  // ==========================================
  it('U-GR-06: Punto de emisión no encontrado → lanza BadRequestException', async () => {
    repository.findPuntoEmision.mockResolvedValue(null as any);

    const error = service.emitirGuiaRemision(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow('auto-generar secuencial');
    expectNothingIssued();
  });

  // ==========================================
  // U-GR-07: Secuencial manual se respeta
  // ==========================================
  it('U-GR-07: Secuencial manual se respeta y no consulta BD', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202606092438363100110010010000000161245294016',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    const dto = createValidDto();
    dto.secuencial = '000000123';

    await service.emitirGuiaRemision(dto);

    expect(repository.getNextSecuencial).not.toHaveBeenCalled();

    expect(claveAccesoService.generate).toHaveBeenCalledWith(
      expect.objectContaining({ secuencial: '000000123' }),
    );
    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({ secuencial: '000000123' }),
      mockTx,
    );
  });

  // ==========================================
  // U-GR-08: Validación de identificación del transportista falla
  // ==========================================
  it('U-GR-08: Identificación transportista inválida → lanza error antes de buscar emisor', async () => {
    const dto = createValidDto();
    dto.rucTransportista = '0924383630001';

    const error = service.emitirGuiaRemision(dto);

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow(
      'Identificación del transportista inválida',
    );
    expect(repository.findEmisorByRuc).not.toHaveBeenCalled();
    expectNothingIssued();
  });

  // ==========================================
  // U-GR-09: Clave de acceso generada con tipo GUIA_REMISION (06)
  // ==========================================
  it('U-GR-09: Clave de acceso se genera con tipoComprobante=06', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202606092438363100110010010000000161245294016',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    await service.emitirGuiaRemision(createValidDto());

    expect(claveAccesoService.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        tipoComprobante: '06',
        ruc: '0924383631001',
      }),
    );
  });

  // ==========================================
  // U-GR-10: XML se construye y firma
  // ==========================================
  it('U-GR-10: XML se construye y se firma con certificado del emisor', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202606092438363100110010010000000161245294016',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    await service.emitirGuiaRemision(createValidDto());

    expect(xmlBuilderService.buildGuiaRemision).toHaveBeenCalledTimes(1);
    expect(xmlSignerService.signXmlForEmisor).toHaveBeenCalledWith(
      expect.any(String),
      '0924383631001',
    );
  });

  // ==========================================
  // U-GR-11: Persistencia fallida emite evento persistencia_fallida
  // ==========================================
  it('U-GR-11: Falla en persistencia emite comprobante.persistencia_fallida', async () => {
    repository.createComprobante.mockRejectedValue(
      new Error('DB connection lost'),
    );
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202606092438363100110010010000000161245294016',
      estado: 'AUTORIZADO',
      mensajes: [],
    });

    await expect(service.emitirGuiaRemision(createValidDto())).rejects.toThrow(
      'DB connection lost',
    );

    expect(eventEmitter.emit.mock.calls).toEqual([
      [
        'comprobante.persistencia_fallida',
        {
          claveAcceso: '0702202606092438363100110010010000000161245294016',
          emisorRuc: '0924383631001',
          tipoComprobante: '06',
          error: 'DB connection lost',
          timestamp: expect.any(Date) as Date,
        },
      ],
    ]);
    expect(steps().slice(-5)).toEqual([
      'send',
      'begin',
      'createComprobante',
      'rollback',
      'emit',
    ]);
    expect(repository.createComprobante.mock.calls[0][1]).toBe(mockTx);
  });

  // ==========================================
  // U-GR-12: Ambiente por defecto cuando no se especifica
  // ==========================================
  it('U-GR-12: Usa ambiente por defecto (PRUEBAS) cuando dto no lo especifica', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202606092438363100110010010000000161245294016',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    const dto = createValidDto();
    delete (dto as any).ambiente;

    await service.emitirGuiaRemision(dto);

    expect(base.getDefaultAmbiente).toHaveBeenCalled();
    expect(claveAccesoService.generate).toHaveBeenCalledWith(
      expect.objectContaining({ ambiente: Ambiente.PRUEBAS }),
    );

    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({ ambiente: Ambiente.PRUEBAS }),
      mockTx,
    );
  });

  // ==========================================
  // U-GR-13: mapResultToGuiaRemisionResponse mapea correctamente
  // ==========================================
  it('U-GR-13: mapResultToGuiaRemisionResponse mapea todos los campos', () => {
    const result = {
      success: true,
      claveAcceso: '1234567890123456789012345678901234567890123456789',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: 'AUTH-001',
      xmlAutorizado: '<xml/>',
      mensajes: [{ identificador: 'INFO', mensaje: 'OK', tipo: 'INFORMATIVO' }],
    };

    const response = (service as any).mapResultToGuiaRemisionResponse(result);

    expect(response.success).toBe(true);
    expect(response.claveAcceso).toBe(result.claveAcceso);
    expect(response.estado).toBe('AUTORIZADO');
    expect(response.fechaAutorizacion).toBe(result.fechaAutorizacion);
    expect(response.numeroAutorizacion).toBe('AUTH-001');
    expect(response.xmlAutorizado).toBe('<xml/>');
    expect(response.mensajes).toHaveLength(1);

    expect(response).toEqual(result);
  });

  // ==========================================
  // U-GR-14: SRI timeout → guarda PENDIENTE y relanza error
  // ==========================================
  it('U-GR-14: SRI timeout → guarda PENDIENTE y relanza error', async () => {
    sriSoapClient.enviarYAutorizar.mockRejectedValue(new Error('SRI timeout'));

    await expect(service.emitirGuiaRemision(createValidDto())).rejects.toThrow(
      'SRI timeout',
    );

    expect(sriSoapClient.enviarYAutorizar).toHaveBeenCalledWith(
      '<guiaRemision>signed</guiaRemision>',
      '0702202606092438363100110010010000000161245294016',
    );
    // Queda guardado para sincronizarlo después
    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({ estado: 'PENDIENTE' }),
      expect.anything(),
    );
    expect(eventEmitter.emit).not.toHaveBeenCalledWith(
      'comprobante.autorizado',
      expect.anything(),
    );
  });

  // ==========================================
  it('guarda ruta y documentos del destinatario recortados a su columna', async () => {
    const dto = createValidDto();
    Object.assign(dto.destinatarios[0], {
      ruta: 'r'.repeat(299) + '😀x',
      codEstabDestino: '0021',
      docAduaneroUnico: 'd'.repeat(25),
      numAutDocSustento: '1'.repeat(60),
    });

    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '1'.repeat(49),
      estado: 'AUTORIZADO',
      mensajes: [],
    });
    await service.emitirGuiaRemision(dto);

    expect(repository.createDestinatarioGuia.mock.calls[0][0]).toMatchObject({
      ruta: 'r'.repeat(299) + '😀',
      cod_estab_destino: '002',
      doc_aduanero_unico: 'd'.repeat(20),
      num_aut_doc_sustento: '1'.repeat(49),
    });
  });

  // U-GR-15: Info adicional se persiste cuando existe
  // ==========================================
  it('U-GR-15: Info adicional se persiste cuando existe en el DTO', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202606092438363100110010010000000161245294016',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    const dto = createValidDto();
    dto.infoAdicional = [{ nombre: 'observacion', valor: 'Traslado urgente' }];

    await service.emitirGuiaRemision(dto);

    expect(repository.createInfoAdicional.mock.calls).toEqual([
      [
        [
          {
            comprobante_id: 'comp-uuid-1',
            nombre: 'observacion',
            valor: 'Traslado urgente',
          },
          {
            comprobante_id: 'comp-uuid-1',
            nombre: 'RUCProveedorSistema',
            valor: PROVEEDOR_RUC,
          },
        ],
        mockTx,
      ],
    ]);
  });

  // ==========================================
  // U-GR-16: Múltiples destinatarios se validan
  // ==========================================
  it('U-GR-16: Múltiples destinatarios se validan correctamente', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202606092438363100110010010000000161245294016',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    const dto = createValidDto();
    dto.destinatarios.push({
      tipoIdentificacionDestinatario: '05',
      identificacionDestinatario: '0200123453',
      razonSocialDestinatario: 'María García',
      dirDestinatario: 'Av. Colón 789, Cuenca',
      motivoTraslado: 'Consignación',
      detalles: [
        { codigoInterno: 'PROD002', descripcion: 'Otro producto', cantidad: 5 },
      ],
    } as any);

    repository.createDestinatarioGuia
      .mockResolvedValueOnce({ id: 'dest-1' } as any)
      .mockResolvedValueOnce({ id: 'dest-2' } as any);

    await service.emitirGuiaRemision(dto);

    // validarIdentificacion se llama para transportista + 2 destinatarios = 3 veces
    expect(
      base.validarIdentificacion.mock.calls.map(([, id, who]) => [id, who]),
    ).toEqual([
      ['0924383631001', 'transportista'],
      ['1710034065', 'destinatario'],
      ['0200123453', 'destinatario'],
    ]);
    expect(repository.createDestinatarioGuia.mock.calls).toEqual([
      [
        expect.objectContaining({
          comprobante_id: 'comp-uuid-1',
          identificacion_destinatario: '1710034065',
        }),
        mockTx,
      ],
      [
        expect.objectContaining({
          comprobante_id: 'comp-uuid-1',
          identificacion_destinatario: '0200123453',
        }),
        mockTx,
      ],
    ]);
    expect(repository.createDetalleGuia.mock.calls).toEqual([
      [
        expect.objectContaining({
          destinatario_id: 'dest-1',
          codigo_interno: 'PROD001',
        }),
        mockTx,
      ],
      [
        expect.objectContaining({
          destinatario_id: 'dest-2',
          codigo_interno: 'PROD002',
        }),
        mockTx,
      ],
    ]);
    // Cada detalle se guarda después de su destinatario y antes del siguiente
    const [dest1, dest2] =
      repository.createDestinatarioGuia.mock.invocationCallOrder;
    const [det1, det2] = repository.createDetalleGuia.mock.invocationCallOrder;
    expect([dest1, det1, dest2, det2]).toEqual(
      [dest1, det1, dest2, det2].sort((a, b) => a - b),
    );
  });
});
