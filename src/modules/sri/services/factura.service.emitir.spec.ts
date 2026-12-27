// Jest mocks are plain functions, so passing them unbound is safe
/* eslint-disable @typescript-eslint/unbound-method */
import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { FacturaService } from './factura.service';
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
import { CreateFacturaDto } from '../dto';
import { TipoIdentificacion, FormaPago, Ambiente } from '../constants';
import { VinculoCatalogoService } from '../../vinculos/vinculo-catalogo.service';
import { ReferenciaExternaService } from '../referencias/referencia-externa.service';

/**
 * Tests unitarios para FacturaService.emitirFactura
 * Cubre el patrón de 3 fases: reservar secuencial → procesar SRI → persistir resultado
 */
describe('FacturaService — Emisión', () => {
  let service: FacturaService;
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

  function createValidDto(): CreateFacturaDto {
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
      detalles: [
        {
          codigoPrincipal: 'PROD001',
          descripcion: 'Servicio de consultoría',
          cantidad: 2,
          precioUnitario: 100,
          descuento: 0,
          impuestos: [
            {
              codigo: '2',
              codigoPorcentaje: '2',
              tarifa: 12,
              baseImponible: 200,
              valor: 24,
            },
          ],
        },
      ],
      pagos: [
        {
          formaPago: FormaPago.SIN_UTILIZACION_SISTEMA_FINANCIERO,
          total: 224,
        },
      ],
    } as any as CreateFacturaDto;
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
      ['createDetalles', repository.createDetalles],
      ['createImpuestos', repository.createImpuestos],
      ['createTotales', repository.createTotales],
      ['createPagos', repository.createPagos],
      ['saveXml', repository.saveXml],
      ['createInfoAdicional', repository.createInfoAdicional],
      ['generate', claveAccesoService.generate],
      ['build', xmlBuilderService.buildFactura],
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
      repository.createDetalles,
      repository.createImpuestos,
      repository.createTotales,
      repository.createPagos,
      repository.createInfoAdicional,
      repository.saveXml,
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
        FacturaService,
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
                '0702202601092438363100110010010000000161245294013',
              ),
          },
        },
        {
          provide: XmlBuilderService,
          useValue: {
            buildFactura: jest.fn().mockReturnValue('<factura>xml</factura>'),
          },
        },
        {
          provide: XmlSignerService,
          useValue: {
            signXmlForEmisor: jest
              .fn()
              .mockResolvedValue('<factura>signed</factura>'),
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
            createDetalles: jest.fn().mockResolvedValue([{ id: 'det-uuid-1' }]),
            createImpuestos: jest
              .fn()
              .mockResolvedValue([{ id: 'imp-uuid-1' }]),
            createTotales: jest.fn().mockResolvedValue([{ id: 'tot-uuid-1' }]),
            createPagos: jest.fn().mockResolvedValue([{ id: 'pag-uuid-1' }]),
            createInfoAdicional: jest
              .fn()
              .mockResolvedValue([{ id: 'info-uuid-1' }]),
            createDetallesAdicionales: jest
              .fn()
              .mockResolvedValue([{ id: 'da-uuid-1' }]),
            saveXml: jest.fn().mockResolvedValue(undefined),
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

    service = module.get(FacturaService);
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
  // U-FAC-01: Emisión exitosa — SRI autoriza
  // ==========================================
  it('U-FAC-01: Emisión exitosa retorna FacturaResponseDto con success=true', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202601092438363100110010010000000161245294013',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      xmlAutorizado: '<factura>autorizado</factura>',
      mensajes: [],
    });

    const dto = createValidDto();
    dto.ambiente = Ambiente.PRODUCCION;

    const result = await service.emitirFactura(dto);

    expect(result.success).toBe(true);
    expect(result.estado).toBe('AUTORIZADO');
    expect(result.claveAcceso).toHaveLength(49);
    expect(result.fechaAutorizacion).toBeDefined();
    expect(result.numeroAutorizacion).toBeDefined();

    // The sequential is reserved and committed before talking to the SRI
    expect(steps()).toEqual([
      'findEmisorByRuc',
      'findPuntoEmision',
      'begin',
      'getNextSecuencial',
      'commit',
      'generate',
      'build',
      'sign',
      'send',
      'begin',
      'createComprobante',
      'createDetalles',
      'createImpuestos',
      'createTotales',
      'createPagos',
      'saveAllXmls',
      'saveXml',
      'createInfoAdicional',
      'commit',
      'emit',
    ]);
    expectWritesOnTx();
    expect(repository.getNextSecuencial).toHaveBeenCalledWith(
      'pe-uuid-1',
      '01',
      Ambiente.PRODUCCION,
      mockTx,
    );
    expect(claveAccesoService.generate).toHaveBeenCalledWith(
      expect.objectContaining({ secuencial: '000000016' }),
    );
    expect(sriSoapClient.enviarYAutorizar).toHaveBeenCalledWith(
      '<factura>signed</factura>',
      '0702202601092438363100110010010000000161245294013',
    );
    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({
        emisor_id: 'emisor-uuid-1',
        punto_emision_id: 'pe-uuid-1',
        secuencial: '000000016',
        clave_acceso: '0702202601092438363100110010010000000161245294013',
        fecha_emision: '2026-02-07',
        estado: 'AUTORIZADO',
        total_sin_impuestos: 200,
        importe_total: 224,
      }),
      mockTx,
    );
    expect(repository.createInfoAdicional).toHaveBeenCalledWith(
      [
        {
          comprobante_id: 'comp-uuid-1',
          nombre: 'RUCProveedorSistema',
          valor: PROVEEDOR_RUC,
        },
      ],
      mockTx,
    );
  });

  it('suma la propina al total, sin sumarla a la base ni al IVA', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202601092438363100110010010000000161245294013',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      xmlAutorizado: '<factura>autorizado</factura>',
      mensajes: [],
    });
    const dto = createValidDto();
    dto.propina = 20.05;

    await service.emitirFactura(dto);

    const [{ infoFactura }] = xmlBuilderService.buildFactura.mock.calls[0];
    expect(infoFactura).toMatchObject({
      totalSinImpuestos: 200,
      propina: 20.05,
      importeTotal: 244.05,
    });
    expect(infoFactura.totalConImpuestos[0].valor).toBe(24);
    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({ propina: 20.05, importe_total: 244.05 }),
      mockTx,
    );
  });

  it('sin propina el total y el XML quedan como antes', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202601092438363100110010010000000161245294013',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      xmlAutorizado: '<factura>autorizado</factura>',
      mensajes: [],
    });
    await service.emitirFactura(createValidDto());

    const [{ infoFactura }] = xmlBuilderService.buildFactura.mock.calls[0];
    expect(infoFactura.propina).toBeUndefined();
    expect(infoFactura.importeTotal).toBe(224);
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

    await service.emitirFactura(createValidDto());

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

    await service.emitirFactura(createValidDto());

    expect(tx.commit).toHaveBeenCalled();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  // ==========================================
  // U-FAC-02: SRI devuelve comprobante (DEVUELTA)
  // ==========================================
  it('U-FAC-02: SRI devuelve comprobante → estado=DEVUELTA y emite evento rechazado', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: false,
      claveAcceso: '0702202601092438363100110010010000000161245294013',
      estado: 'DEVUELTA',
      mensajes: [
        { identificador: 'ERROR_1', mensaje: 'Campo inválido', tipo: 'ERROR' },
      ],
    });

    const result = await service.emitirFactura(createValidDto());

    expect(result.success).toBe(false);
    expect(result.estado).toBe('DEVUELTA');
    expect(result.mensajes).toHaveLength(1);
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      'comprobante.rechazado',
      expect.objectContaining({ estado: 'DEVUELTA' }),
    );

    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({ estado: 'DEVUELTA', estado_sri: 'DEVUELTA' }),
      mockTx,
    );
    expect(eventEmitter.emit).toHaveBeenCalledTimes(1);
    expect(steps().slice(-2)).toEqual(['commit', 'emit']);
  });

  // ==========================================
  // U-FAC-03: SRI rechaza comprobante (RECHAZADO)
  // ==========================================
  it('U-FAC-03: SRI rechaza → estado=RECHAZADO y emite evento rechazado', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: false,
      claveAcceso: '0702202601092438363100110010010000000161245294013',
      estado: 'RECHAZADO',
      mensajes: [
        { identificador: 'ERROR_2', mensaje: 'Firma inválida', tipo: 'ERROR' },
      ],
    });

    const result = await service.emitirFactura(createValidDto());

    expect(result.success).toBe(false);
    expect(result.estado).toBe('RECHAZADO');
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      'comprobante.rechazado',
      expect.objectContaining({ estado: 'RECHAZADO' }),
    );

    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({ estado: 'RECHAZADO', estado_sri: 'RECHAZADO' }),
      mockTx,
    );
    expect(eventEmitter.emit).toHaveBeenCalledTimes(1);
    expect(steps().slice(-2)).toEqual(['commit', 'emit']);
  });

  // ==========================================
  // U-FAC-04: SRI timeout → persiste como PENDIENTE y relanza error
  // ==========================================
  it('U-FAC-04: SRI timeout → persiste PENDIENTE y relanza error', async () => {
    sriSoapClient.enviarYAutorizar.mockRejectedValue(new Error('SRI timeout'));

    await expect(service.emitirFactura(createValidDto())).rejects.toThrow(
      'SRI timeout',
    );

    // Debe haber persistido como PENDIENTE (executeInTransaction llamado 2 veces: secuencial + persistencia)
    expect(repository.executeInTransaction).toHaveBeenCalledTimes(2);

    expect(tx.commit).toHaveBeenCalledTimes(2);
    expect(steps()).toEqual([
      'findEmisorByRuc',
      'findPuntoEmision',
      'begin',
      'getNextSecuencial',
      'commit',
      'generate',
      'build',
      'sign',
      'send',
      'begin',
      'createComprobante',
      'createDetalles',
      'createImpuestos',
      'createTotales',
      'createPagos',
      'saveAllXmls',
      'saveXml',
      'createInfoAdicional',
      'commit',
    ]);
    expectWritesOnTx();
    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({
        clave_acceso: '0702202601092438363100110010010000000161245294013',
        estado: 'PENDIENTE',
        estado_sri: 'PENDIENTE',
      }),
      mockTx,
    );
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  // ==========================================
  // U-FAC-05: Emisor no encontrado
  // ==========================================
  it('U-FAC-05: Emisor no encontrado → lanza BadRequestException', async () => {
    repository.findEmisorByRuc.mockResolvedValue(null as any);

    const error = service.emitirFactura(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow(
      'punto de emisión 001-001 no encontrado',
    );
    expectNothingIssued();
  });

  // ==========================================
  // U-FAC-06: Emisor sin certificado digital
  // ==========================================
  it('U-FAC-06: Emisor sin certificado → lanza BadRequestException', async () => {
    repository.findEmisorByRuc.mockResolvedValue({
      ...mockEmisor,
      certificado_nombre: null,
      tiene_password: false,
    } as any);

    const error = service.emitirFactura(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow(
      'no tiene certificado digital configurado',
    );
    expectNothingIssued();
  });

  // ==========================================
  // U-FAC-07: Punto de emisión no encontrado
  // ==========================================
  it('U-FAC-07: Punto de emisión no encontrado → lanza BadRequestException', async () => {
    repository.findPuntoEmision.mockResolvedValue(null as any);

    const error = service.emitirFactura(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow(
      'punto de emisión 001-001 no encontrado',
    );
    expectNothingIssued();
  });

  // ==========================================
  // U-FAC-08: Secuencial manual se respeta
  // ==========================================
  it('U-FAC-08: Secuencial manual se respeta y no consulta BD', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202601092438363100110010010000000161245294013',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    const dto = createValidDto();
    dto.secuencial = '000000123';

    await service.emitirFactura(dto);

    // No debe llamar getNextSecuencial ni executeInTransaction para reservar
    expect(repository.getNextSecuencial).not.toHaveBeenCalled();

    expect(claveAccesoService.generate).toHaveBeenCalledWith(
      expect.objectContaining({ secuencial: '000000123' }),
    );
    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({ secuencial: '000000123' }),
      mockTx,
    );
    expect(tx.begin).toHaveBeenCalledTimes(1);
  });

  // ==========================================
  // U-FAC-09: Validación de identificación falla
  // ==========================================
  it('U-FAC-09: Identificación inválida → lanza error antes de buscar emisor', async () => {
    const dto = createValidDto();
    dto.comprador.identificacion = '1710034060';

    const error = service.emitirFactura(dto);

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow(
      'Identificación del comprador inválida',
    );
    expect(repository.findEmisorByRuc).not.toHaveBeenCalled();
    expectNothingIssued();
  });

  // ==========================================
  // U-FAC-10: Validación de impuestos falla
  // ==========================================
  it('U-FAC-10: Impuestos inválidos → lanza error', async () => {
    catalogoValidator.validateImpuestos.mockResolvedValue({
      valid: false,
      errors: ['no existe'],
    });

    const error = service.emitirFactura(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow('Códigos de impuesto inválidos');
    expectNothingIssued();
  });

  // ==========================================
  // U-FAC-11: Validación de formas de pago falla
  // ==========================================
  it('U-FAC-11: Forma de pago inválida → lanza error', async () => {
    catalogoValidator.validateFormasPago.mockResolvedValue({
      valid: false,
      errors: ['no existe'],
    });

    const error = service.emitirFactura(createValidDto());

    await expect(error).rejects.toThrow(BadRequestException);
    await expect(error).rejects.toThrow('Formas de pago inválidas');
    expectNothingIssued();
  });

  // ==========================================
  // U-FAC-12: Clave de acceso generada correctamente
  // ==========================================
  it('U-FAC-12: Clave de acceso se genera con datos correctos', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202601092438363100110010010000000161245294013',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    await service.emitirFactura(createValidDto());

    expect(claveAccesoService.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        tipoComprobante: '01',
        ruc: '0924383631001',
        establecimiento: '001',
        puntoEmision: '001',
      }),
    );
  });

  // ==========================================
  // U-FAC-13: XML se construye y firma
  // ==========================================
  it('U-FAC-13: XML se construye y se firma con certificado del emisor', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202601092438363100110010010000000161245294013',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    await service.emitirFactura(createValidDto());

    expect(xmlBuilderService.buildFactura).toHaveBeenCalledTimes(1);
    expect(xmlSignerService.signXmlForEmisor).toHaveBeenCalledWith(
      expect.any(String),
      '0924383631001',
    );
  });

  // ==========================================
  // U-FAC-14: Evento comprobante.autorizado emitido
  // ==========================================
  it('U-FAC-14: Autorización exitosa emite evento comprobante.autorizado', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202601092438363100110010010000000161245294013',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    await service.emitirFactura(createValidDto());

    expect(eventEmitter.emit).toHaveBeenCalledWith(
      'comprobante.autorizado',
      expect.objectContaining({
        tipoComprobante: '01',
        claveAcceso: expect.any(String),
      }),
    );

    expect(eventEmitter.emit.mock.calls).toEqual([
      [
        'comprobante.autorizado',
        {
          emisorId: 'emisor-uuid-1',
          claveAcceso: '0702202601092438363100110010010000000161245294013',
          tipoComprobante: '01',
          secuencial: '000000016',
          fechaAutorizacion: '2026-02-07T12:00:00Z',
          numeroAutorizacion: '1234567890',
        },
      ],
    ]);
    expect(steps().slice(-2)).toEqual(['commit', 'emit']);
  });

  // ==========================================
  // U-FAC-15: Descuento > subtotal lanza error
  // ==========================================
  it('U-FAC-15: Descuento mayor al subtotal del detalle → lanza BadRequestException', async () => {
    const dto = createValidDto();
    dto.detalles[0].descuento = 500; // subtotal = 2*100 = 200, descuento 500 > 200

    await expect(service.emitirFactura(dto)).rejects.toThrow(
      BadRequestException,
    );

    expectNothingIssued();
  });

  it('acepta un descuento total aunque el producto no sea exacto en binario', async () => {
    const dto = createValidDto();
    // 100 * 0.29 es 28.999999999999996 en punto flotante
    Object.assign(dto.detalles[0], {
      cantidad: 100,
      precioUnitario: 0.29,
      descuento: 29,
    });
    dto.detalles[0].impuestos[0].baseImponible = 0;
    dto.detalles[0].impuestos[0].valor = 0;
    dto.secuencial = '1';

    await service.generarXmlPreview(dto);

    const [{ detalles, infoFactura }] =
      xmlBuilderService.buildFactura.mock.calls[0];
    expect(detalles[0].precioTotalSinImpuesto).toBe(0);
    expect(infoFactura.importeTotal).toBe(0);
  });

  // ==========================================
  // U-FAC-16: generarXmlPreview sin secuencial
  // ==========================================
  it('U-FAC-16: generarXmlPreview sin secuencial → lanza BadRequestException', async () => {
    const dto = createValidDto();
    delete dto.secuencial;

    await expect(service.generarXmlPreview(dto)).rejects.toThrow(
      BadRequestException,
    );
    expect(xmlBuilderService.buildFactura).not.toHaveBeenCalled();
  });

  // ==========================================
  // U-FAC-17: generarXmlPreview con secuencial válido
  // ==========================================
  it('U-FAC-17: generarXmlPreview genera XML correctamente', async () => {
    const dto = createValidDto();
    dto.secuencial = '000000001';

    const xml = await service.generarXmlPreview(dto);

    expect(xml).toBe('<factura>xml</factura>');
    expect(claveAccesoService.generate).toHaveBeenCalledWith(
      expect.objectContaining({ secuencial: '000000001' }),
    );
    expect(steps()).toEqual(['generate', 'build']);
  });

  // ==========================================
  // U-FAC-18: generarFacturaFirmadaDebug sin secuencial
  // ==========================================
  it('U-FAC-18: generarFacturaFirmadaDebug sin secuencial → lanza BadRequestException', async () => {
    const dto = createValidDto();
    delete dto.secuencial;

    await expect(service.generarFacturaFirmadaDebug(dto)).rejects.toThrow(
      BadRequestException,
    );
  });

  // ==========================================
  // U-FAC-19: generarFacturaFirmadaDebug genera XML firmado
  // ==========================================
  it('U-FAC-19: generarFacturaFirmadaDebug retorna XML sin firma y firmado', async () => {
    const dto = createValidDto();
    dto.secuencial = '000000001';

    const result = await service.generarFacturaFirmadaDebug(dto);

    expect(result.claveAcceso).toHaveLength(49);
    expect(result.xmlSinFirma).toBeDefined();
    expect(result.xmlFirmado).toBeDefined();
    expect(xmlSignerService.signXmlForEmisor).toHaveBeenCalled();

    expect(result.xmlSinFirma).toBe('<factura>xml</factura>');
    expect(result.xmlFirmado).toBe('<factura>signed</factura>');
    expect(sriSoapClient.enviarYAutorizar).not.toHaveBeenCalled();
    expect(tx.begin).not.toHaveBeenCalled();
  });

  // ==========================================
  // U-FAC-20: mapResultToResponse mapea correctamente
  // ==========================================
  it('U-FAC-20: mapResultToResponse mapea todos los campos', () => {
    const result = {
      success: true,
      claveAcceso: '1234567890123456789012345678901234567890123456789',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: 'AUTH-001',
      xmlAutorizado: '<xml/>',
      mensajes: [{ identificador: 'INFO', mensaje: 'OK', tipo: 'INFORMATIVO' }],
    };

    const response = (service as any).mapResultToResponse(result);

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
  // U-FAC-21: Persistencia fallida emite evento persistencia_fallida
  // ==========================================
  it('U-FAC-21: Falla en persistencia post-autorización emite comprobante.persistencia_fallida', async () => {
    repository.createComprobante.mockRejectedValue(
      new Error('DB connection lost'),
    );
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202601092438363100110010010000000161245294013',
      estado: 'AUTORIZADO',
      mensajes: [],
    });

    await expect(service.emitirFactura(createValidDto())).rejects.toThrow(
      'DB connection lost',
    );

    expect(eventEmitter.emit.mock.calls).toEqual([
      [
        'comprobante.persistencia_fallida',
        {
          claveAcceso: '0702202601092438363100110010010000000161245294013',
          emisorRuc: '0924383631001',
          tipoComprobante: '01',
          error: 'DB connection lost',
          timestamp: expect.any(Date) as Date,
        },
      ],
    ]);
    expect(steps().slice(-5)).toEqual([
      'send',
      'begin',
      'createComprobante',
      'emit',
      'rollback',
    ]);
    expect(repository.createComprobante.mock.calls[0][1]).toBe(mockTx);
  });

  // ==========================================
  // U-FAC-22: Ambiente por defecto cuando no se especifica
  // ==========================================
  it('U-FAC-22: Usa ambiente por defecto (PRUEBAS) cuando dto no lo especifica', async () => {
    sriSoapClient.enviarYAutorizar.mockResolvedValue({
      success: true,
      claveAcceso: '0702202601092438363100110010010000000161245294013',
      estado: 'AUTORIZADO',
      fechaAutorizacion: '2026-02-07T12:00:00Z',
      numeroAutorizacion: '1234567890',
      mensajes: [],
    });

    const dto = createValidDto();
    delete (dto as any).ambiente;

    await service.emitirFactura(dto);

    expect(base.getDefaultAmbiente).toHaveBeenCalled();
    expect(claveAccesoService.generate).toHaveBeenCalledWith(
      expect.objectContaining({ ambiente: Ambiente.PRUEBAS }),
    );

    expect(repository.createComprobante).toHaveBeenCalledWith(
      expect.objectContaining({ ambiente: Ambiente.PRUEBAS }),
      mockTx,
    );
  });
});
