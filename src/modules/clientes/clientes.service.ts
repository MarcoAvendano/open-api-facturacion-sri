import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConflictoConDatos } from '../../common/filters/conflicto-con-datos';
import { esDuplicado } from '../../database/drizzle-errors';
import type {
  ClientesSelect,
  ClientesUpdate,
  EstadoCatalogo,
} from '../../database/schema';
import { IdentificacionValidatorService } from '../sri/services/identificacion-validator.service';
import { ClientesRepository } from './clientes.repository';
import { paginar, type QueryCatalogoDto } from './dto/catalogo.dto';
import type {
  ClienteDto,
  CreateClienteDto,
  UpdateClienteDto,
} from './dto/cliente.dto';

const aDto = (row: ClientesSelect): ClienteDto => ({
  id: row.id,
  tipoIdentificacion: row.tipo_identificacion,
  identificacion: row.identificacion,
  razonSocial: row.razon_social,
  direccion: row.direccion,
  email: row.email,
  telefono: row.telefono,
  estado: row.estado,
  origen: row.origen,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

@Injectable()
export class ClientesService {
  constructor(
    private readonly repository: ClientesRepository,
    private readonly identificaciones: IdentificacionValidatorService,
  ) {}

  async findAll(tenantId: string, query: QueryCatalogoDto) {
    const { data, total } = await this.repository.findPage(tenantId, query);
    return paginar(data.map(aDto), total, query);
  }

  async findOne(tenantId: string, id: string): Promise<ClienteDto> {
    return this.encontrado(await this.repository.findById(tenantId, id));
  }

  async create(tenantId: string, dto: CreateClienteDto): Promise<ClienteDto> {
    const { valido, error } = this.identificaciones.validar(
      dto.tipoIdentificacion,
      dto.identificacion,
    );
    if (!valido) {
      throw new BadRequestException(`Identificación inválida: ${error}`);
    }
    try {
      return aDto(
        await this.repository.create({
          tenant_id: tenantId,
          tipo_identificacion: dto.tipoIdentificacion,
          identificacion: dto.identificacion,
          razon_social: dto.razonSocial,
          direccion: dto.direccion,
          email: dto.email,
          telefono: dto.telefono,
        }),
      );
    } catch (failure) {
      if (!esDuplicado(failure, 'clientes_tenant_identificacion_key')) {
        throw failure;
      }
      const actual = await this.repository.findByIdentificacion(
        tenantId,
        dto.tipoIdentificacion,
        dto.identificacion,
      );
      throw new ConflictoConDatos(
        'Ya existe un cliente con esa identificación',
        { id: actual?.id, estado: actual?.estado },
      );
    }
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateClienteDto,
  ): Promise<ClienteDto> {
    return this.cambiar(tenantId, id, {
      razon_social: dto.razonSocial,
      direccion: dto.direccion,
      email: dto.email,
      telefono: dto.telefono,
    });
  }

  async setEstado(
    tenantId: string,
    id: string,
    estado: EstadoCatalogo,
  ): Promise<ClienteDto> {
    return this.cambiar(tenantId, id, { estado });
  }

  private async cambiar(tenantId: string, id: string, changes: ClientesUpdate) {
    return this.encontrado(await this.repository.update(tenantId, id, changes));
  }

  private encontrado(row: ClientesSelect | undefined): ClienteDto {
    if (!row) throw new NotFoundException('Cliente no encontrado');
    return aDto(row);
  }
}
