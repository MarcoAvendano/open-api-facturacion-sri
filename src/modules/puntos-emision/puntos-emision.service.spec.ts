import { Test } from '@nestjs/testing';
import {
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PuntosEmisionService } from './puntos-emision.service';
import { PuntosEmisionRepository } from './puntos-emision.repository';
import { Ambiente, TipoComprobante } from '../sri/constants';
import {
  CreatePuntoEmisionDto,
  UpdatePuntoEmisionDto,
  UpdateSecuencialDto,
} from './dto';

describe('PuntosEmisionService', () => {
  let service: PuntosEmisionService;
  let repository: jest.Mocked<PuntosEmisionRepository>;

  const mockPuntoRow = {
    id: 'pe-uuid-1',
    emisor_id: 'emisor-uuid-1',
    establecimiento_id: 'est-uuid-1',
    establecimiento: '001',
    punto_emision: '001',
    direccion: 'Av. Principal 123',
    descripcion: 'Caja Principal',
    estado: 'ACTIVO',
    created_at: new Date('2026-01-01'),
  };

  const mockSecuencialRow = {
    id: 'sec-uuid-1',
    punto_emision_id: 'pe-uuid-1',
    tipo_comprobante: '01',
    ultimo_secuencial: 5,
    ambiente: Ambiente.PRUEBAS,
    updated_at: new Date('2026-01-01'),
  };

  const secuencial = (tipo_comprobante: string, ultimo_secuencial: number) => ({
    ...mockSecuencialRow,
    tipo_comprobante,
    ultimo_secuencial,
  });

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        PuntosEmisionService,
        {
          provide: PuntosEmisionRepository,
          useValue: {
            findManyByEmisor: jest.fn(),
            findOne: jest.fn(),
            emisorExists: jest.fn(),
            existsByCodigo: jest.fn(),
            establecimientoExists: jest.fn(),
            createConSecuenciales: jest.fn(),
            updateDireccion: jest.fn(),
            update: jest.fn(),
            findSecuencialesByEmisor: jest.fn(),
            findSecuenciales: jest.fn(),
            updateSecuencial: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get(PuntosEmisionService);
    repository = module.get(PuntosEmisionRepository);

    jest.clearAllMocks();
    repository.findSecuenciales.mockResolvedValue([secuencial('01', 5)]);
  });

  // ─── findAll ────────────────────────────────────────────────────────────

  describe('findAll', () => {
    it('debe retornar puntos de emisión con secuenciales', async () => {
      repository.findManyByEmisor.mockResolvedValueOnce([mockPuntoRow]);
      repository.findSecuenciales.mockResolvedValueOnce([
        secuencial('01', 5),
        secuencial('04', 2),
      ]);

      const result = await service.findAll('emisor-uuid-1', Ambiente.PRUEBAS);

      expect(result).toHaveLength(1);
      expect(result[0].establecimiento).toBe('001');
      expect(result[0].puntoEmision).toBe('001');
      expect(result[0].secuenciales).toEqual({ '01': 5, '04': 2 });
      expect(repository.findManyByEmisor).toHaveBeenCalledWith('emisor-uuid-1');
      expect(repository.findSecuenciales).toHaveBeenCalledWith(
        'pe-uuid-1',
        Ambiente.PRUEBAS,
      );
    });

    it('debe retornar array vacío si el emisor no tiene puntos', async () => {
      repository.findManyByEmisor.mockResolvedValueOnce([]);

      const result = await service.findAll('emisor-uuid-1', Ambiente.PRUEBAS);

      expect(result).toEqual([]);
    });
  });

  // ─── findOne ────────────────────────────────────────────────────────────

  describe('findOne', () => {
    it('debe retornar un punto de emisión específico', async () => {
      repository.findOne.mockResolvedValueOnce(mockPuntoRow);

      const result = await service.findOne(
        'emisor-uuid-1',
        'pe-uuid-1',
        Ambiente.PRUEBAS,
      );

      expect(result.id).toBe('pe-uuid-1');
      expect(result.secuenciales).toEqual({ '01': 5 });
      expect(repository.findOne).toHaveBeenCalledWith(
        'emisor-uuid-1',
        'pe-uuid-1',
      );
    });

    it('debe lanzar NotFoundException si no existe', async () => {
      repository.findOne.mockResolvedValueOnce(undefined);

      await expect(
        service.findOne('emisor-uuid-1', 'non-existent', Ambiente.PRUEBAS),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── create ─────────────────────────────────────────────────────────────

  describe('create', () => {
    const createDto: CreatePuntoEmisionDto = {
      establecimiento: '001',
      puntoEmision: '001',
      direccionEstablecimiento: 'Av. Test 123',
      descripcion: 'Caja Principal',
    };

    beforeEach(() => {
      repository.emisorExists.mockResolvedValue(true);
      repository.existsByCodigo.mockResolvedValue(false);
      repository.establecimientoExists.mockResolvedValue(true);
      repository.createConSecuenciales.mockResolvedValue({
        id: 'pe-uuid-1',
        establecimientoCreado: false,
      });
      repository.findOne.mockResolvedValue(mockPuntoRow);
    });

    it('debe crear punto de emisión con establecimiento y secuenciales existentes', async () => {
      const result = await service.create(
        'emisor-uuid-1',
        createDto,
        Ambiente.PRUEBAS,
      );

      expect(result.id).toBe('pe-uuid-1');
      expect(repository.existsByCodigo).toHaveBeenCalledWith(
        'emisor-uuid-1',
        '001',
        '001',
      );
      expect(repository.createConSecuenciales).toHaveBeenCalledWith({
        emisorId: 'emisor-uuid-1',
        establecimiento: '001',
        direccion: 'Av. Test 123',
        puntoEmision: '001',
        descripcion: 'Caja Principal',
        tiposComprobante: [
          TipoComprobante.FACTURA,
          TipoComprobante.NOTA_CREDITO,
          TipoComprobante.NOTA_DEBITO,
          TipoComprobante.GUIA_REMISION,
          TipoComprobante.COMPROBANTE_RETENCION,
        ],
      });
    });

    it('debe enviar null si faltan dirección y descripción', async () => {
      await service.create(
        'emisor-uuid-1',
        {
          establecimiento: '001',
          puntoEmision: '001',
          direccionEstablecimiento: '',
        },
        Ambiente.PRUEBAS,
      );

      expect(repository.createConSecuenciales).toHaveBeenCalledWith(
        expect.objectContaining({ direccion: null, descripcion: null }),
      );
    });

    it.each([undefined, '', '   '])(
      'debe exigir la dirección (%j) si el establecimiento es nuevo',
      async (direccionEstablecimiento) => {
        repository.establecimientoExists.mockResolvedValueOnce(false);

        await expect(
          service.create(
            'emisor-uuid-1',
            {
              ...createDto,
              direccionEstablecimiento,
            },
            Ambiente.PRUEBAS,
          ),
        ).rejects.toThrow(
          new BadRequestException(
            'La dirección es obligatoria para crear el establecimiento 001',
          ),
        );
        expect(repository.createConSecuenciales).not.toHaveBeenCalled();
      },
    );

    it('debe aceptar que falte la dirección si el establecimiento ya existe', async () => {
      await service.create(
        'emisor-uuid-1',
        {
          ...createDto,
          direccionEstablecimiento: undefined,
        },
        Ambiente.PRUEBAS,
      );

      expect(repository.createConSecuenciales).toHaveBeenCalledWith(
        expect.objectContaining({ direccion: null }),
      );
    });

    it('debe guardar la dirección sin espacios alrededor', async () => {
      await service.create(
        'emisor-uuid-1',
        {
          ...createDto,
          direccionEstablecimiento: '  Quito ',
        },
        Ambiente.PRUEBAS,
      );

      expect(repository.createConSecuenciales).toHaveBeenCalledWith(
        expect.objectContaining({ direccion: 'Quito' }),
      );
    });

    it('debe lanzar NotFoundException si el emisor no existe', async () => {
      repository.emisorExists.mockResolvedValueOnce(false);

      await expect(
        service.create('non-existent', createDto, Ambiente.PRUEBAS),
      ).rejects.toThrow(NotFoundException);
      expect(repository.createConSecuenciales).not.toHaveBeenCalled();
    });

    it('debe lanzar ConflictException si el punto ya existe', async () => {
      repository.existsByCodigo.mockResolvedValueOnce(true);

      await expect(
        service.create('emisor-uuid-1', createDto, Ambiente.PRUEBAS),
      ).rejects.toThrow(ConflictException);
      expect(repository.createConSecuenciales).not.toHaveBeenCalled();
    });
  });

  // ─── update ─────────────────────────────────────────────────────────────

  describe('update', () => {
    const updateDto: UpdatePuntoEmisionDto = {
      descripcion: 'Caja Actualizada',
      estado: 'inactivo',
      direccionEstablecimiento: 'Nueva Dir 456',
    };

    it('debe actualizar descripción y estado del punto', async () => {
      repository.findOne.mockResolvedValue(mockPuntoRow);

      const result = await service.update(
        'emisor-uuid-1',
        'pe-uuid-1',
        updateDto,
        Ambiente.PRUEBAS,
      );

      expect(result.id).toBe('pe-uuid-1');
      expect(repository.updateDireccion).toHaveBeenCalledWith(
        'pe-uuid-1',
        'Nueva Dir 456',
      );
      expect(repository.update).toHaveBeenCalledWith('pe-uuid-1', {
        descripcion: 'Caja Actualizada',
        estado: 'INACTIVO',
      });
    });

    it('debe actualizar solo descripción si no hay direccionEstablecimiento ni estado', async () => {
      repository.findOne.mockResolvedValue(mockPuntoRow);

      const result = await service.update(
        'emisor-uuid-1',
        'pe-uuid-1',
        {
          descripcion: 'Nueva desc',
        },
        Ambiente.PRUEBAS,
      );

      expect(result.id).toBe('pe-uuid-1');
      expect(repository.updateDireccion).not.toHaveBeenCalled();
      expect(repository.update).toHaveBeenCalledWith('pe-uuid-1', {
        descripcion: 'Nueva desc',
      });
    });

    it('no debe escribir nada si no hay cambios', async () => {
      repository.findOne.mockResolvedValue(mockPuntoRow);

      await service.update('emisor-uuid-1', 'pe-uuid-1', {}, Ambiente.PRUEBAS);

      expect(repository.updateDireccion).not.toHaveBeenCalled();
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('debe lanzar NotFoundException si el punto no existe', async () => {
      repository.findOne.mockResolvedValueOnce(undefined);

      await expect(
        service.update(
          'emisor-uuid-1',
          'non-existent',
          {
            descripcion: 'test',
          },
          Ambiente.PRUEBAS,
        ),
      ).rejects.toThrow(NotFoundException);
      expect(repository.update).not.toHaveBeenCalled();
    });
  });

  // ─── delete ─────────────────────────────────────────────────────────────

  describe('delete', () => {
    it('debe inactivar un punto activo', async () => {
      repository.findOne
        .mockResolvedValueOnce(mockPuntoRow)
        .mockResolvedValueOnce({ ...mockPuntoRow, estado: 'INACTIVO' });

      const result = await service.delete(
        'emisor-uuid-1',
        'pe-uuid-1',
        Ambiente.PRUEBAS,
      );

      expect(result.estado).toBe('INACTIVO');
      expect(repository.update).toHaveBeenCalledWith('pe-uuid-1', {
        estado: 'INACTIVO',
      });
    });

    it('debe lanzar BadRequestException si ya está inactivo', async () => {
      repository.findOne.mockResolvedValueOnce({
        ...mockPuntoRow,
        estado: 'INACTIVO',
      });

      await expect(
        service.delete('emisor-uuid-1', 'pe-uuid-1', Ambiente.PRUEBAS),
      ).rejects.toThrow(BadRequestException);
      expect(repository.update).not.toHaveBeenCalled();
    });
  });

  // ─── getAllSecuencialesByEmisor ─────────────────────────────────────────

  describe('getAllSecuencialesByEmisor', () => {
    const conPunto = { establecimiento: '001', punto_emision: '001' };

    it('debe retornar todos los secuenciales agrupados por punto', async () => {
      repository.findSecuencialesByEmisor.mockResolvedValueOnce([
        { ...secuencial('01', 5), ...conPunto },
        { ...secuencial('04', 2), ...conPunto },
      ]);

      const result = await service.getAllSecuencialesByEmisor(
        'emisor-uuid-1',
        Ambiente.PRUEBAS,
      );

      expect(result).toHaveLength(2);
      expect(result[0].tipoComprobante).toBe('01');
      expect(result[0].tipoDescripcion).toBe('Factura');
      expect(result[0].proximoSecuencial).toBe(6);
      expect(result[0].establecimiento).toBe('001');
    });

    it('debe retornar "Desconocido" para tipo no reconocido', async () => {
      repository.findSecuencialesByEmisor.mockResolvedValueOnce([
        { ...secuencial('99', 0), ...conPunto },
      ]);

      const result = await service.getAllSecuencialesByEmisor(
        'emisor-uuid-1',
        Ambiente.PRUEBAS,
      );

      expect(result[0].tipoDescripcion).toBe('Desconocido');
    });
  });

  // ─── getSecuenciales ────────────────────────────────────────────────────

  describe('getSecuenciales', () => {
    it('debe retornar secuenciales de un punto específico', async () => {
      repository.findOne.mockResolvedValueOnce(mockPuntoRow);
      repository.findSecuenciales.mockResolvedValue([
        secuencial('01', 5),
        secuencial('04', 2),
      ]);

      const result = await service.getSecuenciales(
        'emisor-uuid-1',
        'pe-uuid-1',
        Ambiente.PRUEBAS,
      );

      expect(result).toHaveLength(2);
      expect(result[0].tipoComprobante).toBe('01');
      expect(result[0].ultimoSecuencial).toBe(5);
      expect(result[0].proximoSecuencial).toBe(6);
    });

    it('debe lanzar NotFoundException si el punto no existe', async () => {
      repository.findOne.mockResolvedValueOnce(undefined);

      await expect(
        service.getSecuenciales(
          'emisor-uuid-1',
          'non-existent',
          Ambiente.PRUEBAS,
        ),
      ).rejects.toThrow(NotFoundException);
      expect(repository.findSecuenciales).not.toHaveBeenCalled();
    });
  });

  // ─── updateSecuencial ───────────────────────────────────────────────────

  describe('updateSecuencial', () => {
    const updateDto: UpdateSecuencialDto = { ultimoSecuencial: 100 };

    beforeEach(() => {
      repository.findOne.mockResolvedValue(mockPuntoRow);
    });

    it('debe actualizar el secuencial exitosamente', async () => {
      repository.updateSecuencial.mockResolvedValueOnce(secuencial('01', 100));

      const result = await service.updateSecuencial(
        'emisor-uuid-1',
        'pe-uuid-1',
        '01',
        updateDto,
        Ambiente.PRUEBAS,
      );

      expect(result.ultimoSecuencial).toBe(100);
      expect(result.proximoSecuencial).toBe(101);
      expect(repository.updateSecuencial).toHaveBeenCalledWith(
        'pe-uuid-1',
        '01',
        100,
        Ambiente.PRUEBAS,
      );
    });

    it('debe lanzar BadRequestException si el tipo de comprobante es inválido', async () => {
      await expect(
        service.updateSecuencial(
          'emisor-uuid-1',
          'pe-uuid-1',
          '99',
          updateDto,
          Ambiente.PRUEBAS,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(repository.updateSecuencial).not.toHaveBeenCalled();
    });

    it('debe lanzar BadRequestException si el secuencial es negativo', async () => {
      await expect(
        service.updateSecuencial(
          'emisor-uuid-1',
          'pe-uuid-1',
          '01',
          {
            ultimoSecuencial: -1,
          },
          Ambiente.PRUEBAS,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(repository.updateSecuencial).not.toHaveBeenCalled();
    });

    it('debe lanzar NotFoundException si el secuencial no existe para el punto', async () => {
      repository.updateSecuencial.mockResolvedValueOnce(undefined);

      await expect(
        service.updateSecuencial(
          'emisor-uuid-1',
          'pe-uuid-1',
          '07',
          updateDto,
          Ambiente.PRUEBAS,
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // ─── mapToResponse (cobertura indirecta) ────────────────────────────────

  describe('mapToResponse (cobertura indirecta)', () => {
    it('debe mapear correctamente con secuenciales undefined', async () => {
      repository.findManyByEmisor.mockResolvedValueOnce([mockPuntoRow]);
      repository.findSecuenciales.mockResolvedValueOnce([]);

      const result = await service.findAll('emisor-uuid-1', Ambiente.PRUEBAS);

      expect(result[0].secuenciales).toEqual({});
    });
  });
});
