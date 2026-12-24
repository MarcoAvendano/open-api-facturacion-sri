// Jest mocks are plain functions, so passing them unbound is safe
/* eslint-disable @typescript-eslint/unbound-method */
import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { RetencionService } from './retencion.service';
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
import { CreateRetencionDto } from '../dto';
import { TipoIdentificacion, Ambiente } from '../constants';
import { ReferenciaExternaService } from '../referencias/referencia-externa.service';

/**
 * Tests unitarios para RetencionService.emitirRetencion
 * Cubre validación de retenciones, firma, envío SRI y persistencia
 */
describe('RetencionService — Emisión', () => {
  let service: RetencionService;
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

  function createValidDto(): CreateRetencionDto {
    return {
      fechaEmision: '07/02/2026',
      emisor: {
        ruc: '0924383631001',
        razonSocial: 'Empresa Test S.A.',
        dirMatriz: 'Av. Amazonas 123, Quito',
        establecimiento: '001',
        puntoEmision: '001',
        obligadoContabilidad: 'SI',
      },
      sujetoRetenido: {
        tipoIdentificacion: TipoIdentificacion.RUC,
        identificacion: '0924383631001',
        razonSocial: 'Proveedor S.A.',
        email: 'proveedor@test.com',
      },
      periodoFiscal: '01/2026',
      impuestos: [
        {
          codigo: '1',
          codigoRetencion: '312',
          baseImponible: 1000,
          porcentajeRetener: 2,
          valorRetenido: 20,
          codDocSustento: '01',
          numDocSustento: '001-001-000000001',
          fechaEmisionDocSustento: '01/02/2026',
          totalSinImpuestos: 1000,
          importeTotal: 1120,
          impuestosDocSustento: [
            {
              codImpuestoDocSustento: '2',
              codigoPorcentaje: '2',
              baseImponible: 1000,
              tarifa: 12,
              valorImpuesto: 120,
            },
          ],
        },
      ],
    } as any as CreateRetencionDto;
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
      ['createRetenciones', repository.createRetenciones],
      ['generate', claveAccesoService.generate],
      ['build', xmlBuilderService.buildRetencion],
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
      repository.createRetenciones,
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
        RetencionService,
        {
          provide: ClaveAccesoService,
          useValue: {
            generate: jest
              .fn()
              .mockReturnValue(
                '0702202607092438363100110010010000000161245294017',
              ),
          },
        },
        {
          provide: XmlBuilderService,
          useValue: {
            buildRetencion: jest
              .fn()
              .mockReturnValue('<retencion>xml</retencion>'),
          },
        },
        {
          provide: XmlSignerService,
          useValue: {
            signXmlForEmisor: jest
              .fn()
              .mockResolvedValue('<retencion>signed</retencion>'),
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
            createRetenciones: jest.fn().mockResolvedValue([]),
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

    service = module.get(RetencionService);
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
  // U-RET-01: Emisión exitosa — SRI autoriza
  // ==========================================
  it('U-RET-01: Emisión exitosa retorna RetencionResponseDto con success=true', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202607092438363100110010010000000161245294017',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      xmlAutorizado: '<retencion>autorizado</retencion>',
      mensajes: [],
    });

    const dto = createValidDto();
    dto.ambiente = Ambiente.PRODUCCION;

    const result = await service.emitirRetencion(dto);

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
      'createRetenciones',
      'saveAllXmls',
      'saveXml',
      'createInfoAdicional',
      'commit',
      'emit',
    ]);
    expectWritesOnTx();
    expect(repository.getNextSecuencial.mock.calls[0].slice(0, 3)).toEqual([
      'pe-uuid-1',
      '07',
      Ambiente.PRODUCCION,
    ]);
    expect(claveAccesoService.generate).toHaveBeenCalledWith(
      expect.objectContaining({ secuencial: '000000016' }),
    );
    expect(xmlSignerService.signXmlForEmisor).toHaveBeenCalledWith(
      '<retencion>xml</retencion>',
      '0924383631001',
    );
    expect(sriSoapClient.enviarYAutorizar).toHaveBeenCalledWith(
      '<retencion>signed</retencion>',
      '0702202607092438363100110010010000000161245294017',
    );
    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({
        emisor_id: 'emisor-uuid-1',
        punto_emision_id: 'pe-uuid-1',
        tipo_comprobante: '07',
        secuencial: '000000016',
        clave_acceso: '0702202607092438363100110010010000000161245294017',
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
    expect(eventEmitter.emit.mock.calls).toEqual([
      [
        'comprobante.autorizado',
        {
          claveAcceso: '0702202607092438363100110010010000000161245294017',
          emisorId: 'emisor-uuid-1',
          secuencial: '000000016',
          emisorRuc: '0924383631001',
          tipoComprobante: '07',
          numeroAutorizacion: '1234567890',
          fechaAutorizacion: '2026-02-07T12:00:00Z',
          timestamp: expect.any(Date) as Date,
        },
      ],
    ]);
    expect(repository.createRetenciones).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          comprobante_id: 'comp-uuid-1',
          codigo_retencion: '312',
          valor_retenido: 20,
          fecha_emision_doc_sustento: '2026-02-01',
          pago_loc_ext: null,
        }),
      ],
      mockTx,
    );
  });

  it('avisa el rechazo que el SRI informa como NO AUTORIZADO', async () => {
    const mensajes = [
      { identificador: '1', mensaje: 'Inválido', tipo: 'ERROR' },
    ];
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: false,
      claveAcceso: 'c',
      estado: 'NO AUTORIZADO',
      mensajes,
    } as any);

    await service.emitirRetencion(createValidDto());

    expect(eventEmitter.emit.mock.calls).toEqual([
      [
        'comprobante.rechazado',
        expect.objectContaining({
          emisorId: 'emisor-uuid-1',
          claveAcceso: claveAccesoService.generate.mock.results[0]
            .value as string,
          estado: 'NO AUTORIZADO',
          mensajes,
        }),
      ],
    ]);
  });

  it('no avisa mientras el SRI lo tiene en proceso', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: false,
      claveAcceso: 'c',
      estado: 'EN PROCESO',
      mensajes: [],
    } as any);

    await service.emitirRetencion(createValidDto());

    expect(tx.commit).toHaveBeenCalled();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  // ==========================================
  // U-RET-02: SRI devuelve comprobante (DEVUELTA)
  // ==========================================
  it('U-RET-02: SRI devuelve comprobante → estado=DEVUELTA', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: false,
      claveAcceso: '0702202607092438363100110010010000000161245294017',
      estado: 'DEVUELTA',
      mensajes: [
        { identificador: 'ERROR_1', mensaje: 'Campo inválido', tipo: 'ERROR' },
      ],
    });

    const result = await service.emitirRetencion(createValidDto());

    expect(result.success).toBe(false);
    expect(result.estado).toBe('DEVUELTA');
    expect(result.mensajes).toHaveLength(1);

    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({ estado: 'DEVUELTA', estado_sri: 'DEVUELTA' }),
      mockTx,
    );
    expect(tx.commit).toHaveBeenCalledTimes(1);
    expect(eventEmitter.emit.mock.calls).toEqual([
      [
        'comprobante.rechazado',
        expect.objectContaining({
          claveAcceso: '0702202607092438363100110010010000000161245294017',
          emisorRuc: '0924383631001',
          tipoComprobante: '07',
          estado: 'DEVUELTA',
        }),
      ],
    ]);
    expect(repository.createInfoAdicional).toHaveBeenCalledWith(
      expect.arrayContaining([
        {
          comprobante_id: 'comp-uuid-1',
          nombre: 'SRI_ERROR_1',
          valor: 'ERROR: Campo inválido',
        },
      ]),
      mockTx,
    );
  });

  // ==========================================
  // U-RET-03: SRI rechaza comprobante (RECHAZADO)
  // ==========================================
  it('U-RET-03: SRI rechaza → estado=RECHAZADO', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: false,
      claveAcceso: '0702202607092438363100110010010000000161245294017',
      estado: 'RECHAZADO',
      mensajes: [
        { identificador: 'ERROR_2', mensaje: 'Firma inválida', tipo: 'ERROR' },
      ],
    });

    const result = await service.emitirRetencion(createValidDto());

    expect(result.success).toBe(false);
    expect(result.estado).toBe('RECHAZADO');

    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({ estado: 'RECHAZADO', estado_sri: 'RECHAZADO' }),
      mockTx,
    );
    expect(tx.commit).toHaveBeenCalledTimes(1);
    expect(eventEmitter.emit.mock.calls).toEqual([
      [
        'comprobante.rechazado',
        expect.objectContaining({
          claveAcceso: '0702202607092438363100110010010000000161245294017',
          emisorRuc: '0924383631001',
          tipoComprobante: '07',
          estado: 'RECHAZADO',
        }),
      ],
    ]);
    expect(repository.createInfoAdicional).toHaveBeenCalledWith(
      expect.arrayContaining([
        {
          comprobante_id: 'comp-uuid-1',
          nombre: 'SRI_ERROR_2',
          valor: 'ERROR: Firma inválida',
        },
      ]),
      mockTx,
    );
  });

  // ==========================================
  // U-RET-04: Emisor no encontrado
  // ==========================================
  it('U-RET-04: Emisor no encontrado → lanza error', async () => {
    repository.findEmisorByRuc.mockResolvedValue(null as any);

    const error = service.emitirRetencion(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow('auto-generar secuencial');
    expectNothingIssued();
  });

  // ==========================================
  // U-RET-05: Emisor sin certificado P12
  // ==========================================
  it('U-RET-05: Emisor sin certificado P12 → lanza BadRequestException', async () => {
    repository.findEmisorByRuc.mockResolvedValue({
      ...mockEmisor,
      tiene_p12: false,
    } as any);

    const error = service.emitirRetencion(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow('no tiene certificado P12');
    expectNothingIssued();
  });

  // ==========================================
  // U-RET-06: Punto de emisión no encontrado
  // ==========================================
  it('U-RET-06: Punto de emisión no encontrado → lanza BadRequestException', async () => {
    repository.findPuntoEmision.mockResolvedValue(null as any);

    const error = service.emitirRetencion(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow('auto-generar secuencial');
    expectNothingIssued();
  });

  // ==========================================
  // U-RET-07: Secuencial manual se respeta
  // ==========================================
  it('U-RET-07: Secuencial manual se respeta y no consulta BD', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202607092438363100110010010000000161245294017',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    const dto = createValidDto();
    dto.secuencial = '000000123';

    await service.emitirRetencion(dto);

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
  // U-RET-08: Validación de identificación falla
  // ==========================================
  it('U-RET-08: Identificación inválida → lanza error antes de buscar emisor', async () => {
    const dto = createValidDto();
    dto.sujetoRetenido.identificacion = '0924383630001';

    const error = service.emitirRetencion(dto);

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow(
      'Identificación del sujeto retenido inválida',
    );
    expect(repository.findEmisorByRuc).not.toHaveBeenCalled();
    expectNothingIssued();
  });

  // ==========================================
  // U-RET-09: Validación de retenciones catálogo falla
  // ==========================================
  it('U-RET-09: Retenciones inválidas → lanza BadRequestException', async () => {
    catalogoValidator.validateRetenciones.mockResolvedValue({
      valid: false,
      errors: ['no existe'],
    });

    const error = service.emitirRetencion(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow('Códigos de retención inválidos');
    expectNothingIssued();
  });

  // ==========================================
  // U-RET-10: Validación de documento sustento falla
  // ==========================================
  it('U-RET-10: Documento sustento inválido → lanza BadRequestException', async () => {
    catalogoValidator.validateDocumentoSustento.mockResolvedValue({
      valid: false,
      error: 'no existe',
    });

    const error = service.emitirRetencion(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow(
      'Código de documento sustento inválido',
    );
    expectNothingIssued();
  });

  // ==========================================
  // U-RET-11: Clave de acceso generada con tipo RETENCION (07)
  // ==========================================
  it('U-RET-11: Clave de acceso se genera con tipoComprobante=07', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202607092438363100110010010000000161245294017',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    await service.emitirRetencion(createValidDto());

    expect(claveAccesoService.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        tipoComprobante: '07',
        ruc: '0924383631001',
      }),
    );
  });

  // ==========================================
  // U-RET-12: XML se construye y firma
  // ==========================================
  it('U-RET-12: XML se construye y se firma con certificado del emisor', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202607092438363100110010010000000161245294017',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    await service.emitirRetencion(createValidDto());

    expect(xmlBuilderService.buildRetencion).toHaveBeenCalledTimes(1);
    expect(xmlSignerService.signXmlForEmisor).toHaveBeenCalledWith(
      expect.any(String),
      '0924383631001',
    );
  });

  // ==========================================
  // U-RET-13: Persistencia fallida emite evento persistencia_fallida
  // ==========================================
  it('U-RET-13: Falla en persistencia emite comprobante.persistencia_fallida', async () => {
    repository.createComprobante.mockRejectedValue(
      new Error('DB connection lost'),
    );
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202607092438363100110010010000000161245294017',
      estado: 'AUTORIZADO',
      mensajes: [],
    });

    await expect(service.emitirRetencion(createValidDto())).rejects.toThrow(
      'DB connection lost',
    );

    expect(eventEmitter.emit.mock.calls).toEqual([
      [
        'comprobante.persistencia_fallida',
        {
          claveAcceso: '0702202607092438363100110010010000000161245294017',
          emisorRuc: '0924383631001',
          tipoComprobante: '07',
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
  // U-RET-14: Ambiente por defecto cuando no se especifica
  // ==========================================
  it('U-RET-14: Usa ambiente por defecto (PRUEBAS) cuando dto no lo especifica', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202607092438363100110010010000000161245294017',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    const dto = createValidDto();
    delete (dto as any).ambiente;

    await service.emitirRetencion(dto);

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
  // U-RET-15: mapResultToRetencionResponse mapea correctamente
  // ==========================================
  it('U-RET-15: mapResultToRetencionResponse mapea todos los campos', () => {
    const result = {
      success: true,
      claveAcceso: '1234567890123456789012345678901234567890123456789',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: 'AUTH-001',
      xmlAutorizado: '<xml/>',
      mensajes: [{ identificador: 'INFO', mensaje: 'OK', tipo: 'INFORMATIVO' }],
    };

    const response = (service as any).mapResultToRetencionResponse(result);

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
  // U-RET-16: SRI timeout → guarda PENDIENTE y relanza error
  // ==========================================
  it('U-RET-16: SRI timeout → guarda PENDIENTE y relanza error', async () => {
    sriSoapClient.enviarYAutorizar.mockRejectedValue(new Error('SRI timeout'));

    await expect(service.emitirRetencion(createValidDto())).rejects.toThrow(
      'SRI timeout',
    );

    expect(sriSoapClient.enviarYAutorizar).toHaveBeenCalledWith(
      '<retencion>signed</retencion>',
      '0702202607092438363100110010010000000161245294017',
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
  it('guarda el período fiscal', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '1'.repeat(49),
      estado: 'AUTORIZADO',
      mensajes: [],
    });
    await service.emitirRetencion(createValidDto());

    expect(repository.createComprobante.mock.calls[0][0]).toMatchObject({
      periodo_fiscal: '01/2026',
    });
  });

  // U-RET-17: Info adicional se persiste cuando existe
  // ==========================================
  it('U-RET-17: Info adicional se persiste cuando existe en el DTO', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202607092438363100110010010000000161245294017',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    const dto = createValidDto();
    dto.infoAdicional = [{ nombre: 'observacion', valor: 'Retención mensual' }];

    await service.emitirRetencion(dto);

    expect(repository.createInfoAdicional.mock.calls).toEqual([
      [
        [
          {
            comprobante_id: 'comp-uuid-1',
            nombre: 'email',
            valor: 'proveedor@test.com',
          },
          {
            comprobante_id: 'comp-uuid-1',
            nombre: 'observacion',
            valor: 'Retención mensual',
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
});
