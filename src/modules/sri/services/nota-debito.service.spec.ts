// Jest mocks are plain functions, so passing them unbound is safe
/* eslint-disable @typescript-eslint/unbound-method */
import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { NotaDebitoService } from './nota-debito.service';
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
import { CreateNotaDebitoDto } from '../dto';
import { TipoIdentificacion, Ambiente } from '../constants';
import { VinculoCatalogoService } from '../../vinculos/vinculo-catalogo.service';
import { ReferenciaExternaService } from '../referencias/referencia-externa.service';

/**
 * Tests unitarios para NotaDebitoService.emitirNotaDebito
 * Cubre validación de motivos, impuestos, firma, envío SRI y persistencia
 */
describe('NotaDebitoService — Emisión', () => {
  let service: NotaDebitoService;
  let claveAccesoService: jest.Mocked<ClaveAccesoService>;
  let xmlBuilderService: jest.Mocked<XmlBuilderService>;
  let xmlSignerService: jest.Mocked<XmlSignerService>;
  let sriSoapClient: jest.Mocked<SriSoapClient>;
  let repository: jest.Mocked<SriRepositoryService>;
  let xmlStorage: jest.Mocked<XmlStorageService>;
  let base: jest.Mocked<SriBaseService>;
  let catalogoValidator: jest.Mocked<CatalogoValidatorService>;
  let eventEmitter: jest.Mocked<EventEmitter2>;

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

  function createValidDto(): CreateNotaDebitoDto {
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
      comprador: {
        tipoIdentificacion: TipoIdentificacion.CEDULA,
        identificacion: '1710034065',
        razonSocial: 'Juan Pérez',
      },
      codDocModificado: '01',
      numDocModificado: '001-001-000000001',
      fechaEmisionDocSustento: '01/02/2026',
      motivos: [
        { razon: 'Interés por mora', valor: 10 },
        { razon: 'Gasto de cobranza', valor: 5 },
      ],
      impuestos: [
        {
          codigo: '2',
          codigoPorcentaje: '2',
          tarifa: 12,
          baseImponible: 15,
          valor: 1.8,
        },
      ],
    } as any as CreateNotaDebitoDto;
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
      ['createTotales', repository.createTotales],
      ['saveXml', repository.saveXml],
      ['createInfoAdicional', repository.createInfoAdicional],
      ['createMotivosNotaDebito', repository.createMotivosNotaDebito],
      ['generate', claveAccesoService.generate],
      ['build', xmlBuilderService.buildNotaDebito],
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
      repository.createTotales,
      repository.createInfoAdicional,
      repository.saveXml,
      repository.createMotivosNotaDebito,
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
        NotaDebitoService,
        {
          provide: VinculoCatalogoService,
          useValue: { vincular: jest.fn() },
        },
        {
          provide: ClaveAccesoService,
          useValue: {
            generate: jest
              .fn()
              .mockReturnValue(
                '0702202605092438363100110010010000000161245294015',
              ),
          },
        },
        {
          provide: XmlBuilderService,
          useValue: {
            buildNotaDebito: jest
              .fn()
              .mockReturnValue('<notaDebito>xml</notaDebito>'),
          },
        },
        {
          provide: XmlSignerService,
          useValue: {
            signXmlForEmisor: jest
              .fn()
              .mockResolvedValue('<notaDebito>signed</notaDebito>'),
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
            createTotales: jest.fn().mockResolvedValue([{ id: 'tot-uuid-1' }]),
            createInfoAdicional: jest
              .fn()
              .mockResolvedValue([{ id: 'info-uuid-1' }]),
            saveXml: jest.fn().mockResolvedValue(undefined),
            createMotivosNotaDebito: jest.fn().mockResolvedValue([]),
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

    service = module.get(NotaDebitoService);
    claveAccesoService = module.get(ClaveAccesoService);
    xmlBuilderService = module.get(XmlBuilderService);
    xmlSignerService = module.get(XmlSignerService);
    sriSoapClient = module.get(SriSoapClient);
    repository = module.get(SriRepositoryService);
    xmlStorage = module.get(XmlStorageService);
    base = module.get(SriBaseService);
    jest.spyOn(base, 'validarIdentificacion');
    jest.spyOn(base, 'getDefaultAmbiente');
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
    eventEmitter = module.get(EventEmitter2);
  });

  // ==========================================
  // U-ND-01: Emisión exitosa — SRI autoriza
  // ==========================================
  it('U-ND-01: Emisión exitosa retorna NotaDebitoResponseDto con success=true', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202605092438363100110010010000000161245294015',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      xmlAutorizado: '<notaDebito>autorizado</notaDebito>',
      mensajes: [],
    });

    const dto = createValidDto();
    dto.ambiente = Ambiente.PRODUCCION;

    const result = await service.emitirNotaDebito(dto);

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
      'createMotivosNotaDebito',
      'createMotivosNotaDebito',
      'createTotales',
      'saveAllXmls',
      'saveXml',
      'createInfoAdicional',
      'commit',
      'emit',
    ]);
    expectWritesOnTx();
    expect(repository.getNextSecuencial.mock.calls[0].slice(0, 3)).toEqual([
      'pe-uuid-1',
      '05',
      Ambiente.PRODUCCION,
    ]);
    expect(claveAccesoService.generate).toHaveBeenCalledWith(
      expect.objectContaining({ secuencial: '000000016' }),
    );
    expect(xmlSignerService.signXmlForEmisor).toHaveBeenCalledWith(
      '<notaDebito>xml</notaDebito>',
      '0924383631001',
    );
    expect(sriSoapClient.enviarYAutorizar).toHaveBeenCalledWith(
      '<notaDebito>signed</notaDebito>',
      '0702202605092438363100110010010000000161245294015',
    );
    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({
        emisor_id: 'emisor-uuid-1',
        punto_emision_id: 'pe-uuid-1',
        tipo_comprobante: '05',
        secuencial: '000000016',
        clave_acceso: '0702202605092438363100110010010000000161245294015',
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
    expect(repository.createMotivosNotaDebito.mock.calls).toEqual([
      [
        [
          {
            comprobante_id: 'comp-uuid-1',
            razon: 'Interés por mora',
            valor: 10,
          },
        ],
        mockTx,
      ],
      [
        [
          {
            comprobante_id: 'comp-uuid-1',
            razon: 'Gasto de cobranza',
            valor: 5,
          },
        ],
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

    await service.emitirNotaDebito({ ...createValidDto(), secuencial: '16' });

    expect(eventEmitter.emit.mock.calls).toEqual([
      [
        'comprobante.autorizado',
        {
          emisorId: 'emisor-uuid-1',
          claveAcceso: claveAccesoService.generate.mock.results[0]
            .value as string,
          tipoComprobante: '05',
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

      await service.emitirNotaDebito(createValidDto());

      expect(eventEmitter.emit.mock.calls).toEqual([
        [
          'comprobante.rechazado',
          {
            emisorId: 'emisor-uuid-1',
            claveAcceso: claveAccesoService.generate.mock.results[0]
              .value as string,
            tipoComprobante: '05',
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

    await service.emitirNotaDebito(createValidDto());

    expect(tx.commit).toHaveBeenCalledTimes(1);
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  // ==========================================
  // U-ND-02: SRI devuelve comprobante (DEVUELTA)
  // ==========================================
  it('U-ND-02: SRI devuelve comprobante → estado=DEVUELTA', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: false,
      claveAcceso: '0702202605092438363100110010010000000161245294015',
      estado: 'DEVUELTA',
      mensajes: [
        { identificador: 'ERROR_1', mensaje: 'Campo inválido', tipo: 'ERROR' },
      ],
    });

    const result = await service.emitirNotaDebito(createValidDto());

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
  // U-ND-03: SRI rechaza comprobante (RECHAZADO)
  // ==========================================
  it('U-ND-03: SRI rechaza → estado=RECHAZADO', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: false,
      claveAcceso: '0702202605092438363100110010010000000161245294015',
      estado: 'RECHAZADO',
      mensajes: [
        { identificador: 'ERROR_2', mensaje: 'Firma inválida', tipo: 'ERROR' },
      ],
    });

    const result = await service.emitirNotaDebito(createValidDto());

    expect(result.success).toBe(false);
    expect(result.estado).toBe('RECHAZADO');

    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({ estado: 'RECHAZADO', estado_sri: 'RECHAZADO' }),
      mockTx,
    );
    expect(tx.commit).toHaveBeenCalledTimes(1);
  });

  // ==========================================
  // U-ND-04: Emisor no encontrado
  // ==========================================
  it('U-ND-04: Emisor no encontrado → lanza error', async () => {
    repository.findEmisorByRuc.mockResolvedValue(null as any);

    const error = service.emitirNotaDebito(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow('auto-generar secuencial');
    expectNothingIssued();
  });

  // ==========================================
  // U-ND-05: Emisor sin certificado P12
  // ==========================================
  it('U-ND-05: Emisor sin certificado P12 → lanza BadRequestException', async () => {
    repository.findEmisorByRuc.mockResolvedValue({
      ...mockEmisor,
      tiene_p12: false,
    } as any);

    const error = service.emitirNotaDebito(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow('no tiene certificado P12');
    expectNothingIssued();
  });

  // ==========================================
  // U-ND-06: Punto de emisión no encontrado
  // ==========================================
  it('U-ND-06: Punto de emisión no encontrado → lanza BadRequestException', async () => {
    repository.findPuntoEmision.mockResolvedValue(null as any);

    const error = service.emitirNotaDebito(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow('auto-generar secuencial');
    expectNothingIssued();
  });

  // ==========================================
  // U-ND-07: Secuencial manual se respeta
  // ==========================================
  it('U-ND-07: Secuencial manual se respeta y no consulta BD', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202605092438363100110010010000000161245294015',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    const dto = createValidDto();
    dto.secuencial = '000000123';

    await service.emitirNotaDebito(dto);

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
  // U-ND-08: Validación de identificación falla
  // ==========================================
  it('U-ND-08: Identificación inválida → lanza error antes de buscar emisor', async () => {
    const dto = createValidDto();
    dto.comprador.identificacion = '1710034060';

    const error = service.emitirNotaDebito(dto);

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow(
      'Identificación del comprador inválida',
    );
    expect(repository.findEmisorByRuc).not.toHaveBeenCalled();
    expectNothingIssued();
  });

  // ==========================================
  // U-ND-09: Validación de impuestos via CatalogoValidator falla
  // ==========================================
  it('U-ND-09: Impuestos inválidos (catalogoValidator) → lanza BadRequestException', async () => {
    catalogoValidator.validateImpuestos.mockResolvedValue({
      valid: false,
      errors: ['Código de impuesto 99 no existe'],
    });

    const error = service.emitirNotaDebito(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow('Códigos de impuesto inválidos');
    expectNothingIssued();
  });

  // ==========================================
  // U-ND-10: Validación de documento sustento falla
  // ==========================================
  it('U-ND-10: Documento sustento inválido → lanza BadRequestException', async () => {
    catalogoValidator.validateDocumentoSustento.mockResolvedValue({
      valid: false,
      error: 'no existe',
    });

    const error = service.emitirNotaDebito(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow(
      'Código de documento sustento inválido',
    );
    expectNothingIssued();
  });

  // ==========================================
  // U-ND-11: Clave de acceso generada con tipo NOTA_DEBITO (05)
  // ==========================================
  it('U-ND-11: Clave de acceso se genera con tipoComprobante=05', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202605092438363100110010010000000161245294015',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    await service.emitirNotaDebito(createValidDto());

    expect(claveAccesoService.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        tipoComprobante: '05',
        ruc: '0924383631001',
      }),
    );
  });

  // ==========================================
  // U-ND-12: XML se construye y firma
  // ==========================================
  it('U-ND-12: XML se construye y se firma con certificado del emisor', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202605092438363100110010010000000161245294015',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    await service.emitirNotaDebito(createValidDto());

    expect(xmlBuilderService.buildNotaDebito).toHaveBeenCalledTimes(1);
    expect(xmlSignerService.signXmlForEmisor).toHaveBeenCalledWith(
      expect.any(String),
      '0924383631001',
    );
  });

  // ==========================================
  // U-ND-13: Persistencia fallida emite evento persistencia_fallida
  // ==========================================
  it('U-ND-13: Falla en persistencia emite comprobante.persistencia_fallida', async () => {
    repository.createComprobante.mockRejectedValue(
      new Error('DB connection lost'),
    );
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202605092438363100110010010000000161245294015',
      estado: 'AUTORIZADO',
      mensajes: [],
    });

    await expect(service.emitirNotaDebito(createValidDto())).rejects.toThrow(
      'DB connection lost',
    );

    expect(eventEmitter.emit.mock.calls).toEqual([
      [
        'comprobante.persistencia_fallida',
        {
          claveAcceso: '0702202605092438363100110010010000000161245294015',
          emisorRuc: '0924383631001',
          tipoComprobante: '05',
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
  // U-ND-14: Ambiente por defecto cuando no se especifica
  // ==========================================
  it('U-ND-14: Usa ambiente por defecto (PRUEBAS) cuando dto no lo especifica', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202605092438363100110010010000000161245294015',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    const dto = createValidDto();
    delete (dto as any).ambiente;

    await service.emitirNotaDebito(dto);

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
  // U-ND-15: mapResultToNotaDebitoResponse mapea correctamente
  // ==========================================
  it('U-ND-15: mapResultToNotaDebitoResponse mapea todos los campos', () => {
    const result = {
      success: true,
      claveAcceso: '1234567890123456789012345678901234567890123456789',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: 'AUTH-001',
      xmlAutorizado: '<xml/>',
      mensajes: [{ identificador: 'INFO', mensaje: 'OK', tipo: 'INFORMATIVO' }],
    };

    const response = (service as any).mapResultToNotaDebitoResponse(result);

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
  // U-ND-16: SRI timeout → guarda PENDIENTE y relanza error
  // ==========================================
  it('U-ND-16: SRI timeout → guarda PENDIENTE y relanza error', async () => {
    sriSoapClient.enviarYAutorizar.mockRejectedValue(new Error('SRI timeout'));

    await expect(service.emitirNotaDebito(createValidDto())).rejects.toThrow(
      'SRI timeout',
    );

    expect(sriSoapClient.enviarYAutorizar).toHaveBeenCalledWith(
      '<notaDebito>signed</notaDebito>',
      '0702202605092438363100110010010000000161245294015',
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
  // U-ND-17: Cálculo de totales con motivos e impuestos
  // ==========================================
  it('U-ND-17: Cálculo de totalSinImpuestos y valorTotal correctos', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202605092438363100110010010000000161245294015',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    await service.emitirNotaDebito(createValidDto());

    // createComprobante se llama con total_sin_impuestos=15 (10+5) y importe_total=16.8 (15+1.8)
    const callArg = repository.createComprobante.mock.calls[0][0];
    expect(callArg.total_sin_impuestos).toBe(15);
    expect(callArg.importe_total).toBe(16.8);
  });
});
