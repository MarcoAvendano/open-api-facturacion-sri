import { Injectable, NotFoundException } from '@nestjs/common';
import { ConflictoConDatos } from '../../common/filters/conflicto-con-datos';
import { esDuplicado } from '../../database/drizzle-errors';
import type {
  EstadoCatalogo,
  ProductosSelect,
  ProductosUpdate,
} from '../../database/schema';
import { paginar, type QueryCatalogoDto } from '../clientes/dto/catalogo.dto';
import type {
  CreateProductoDto,
  ProductoDto,
  UpdateProductoDto,
} from './dto/producto.dto';
import { ProductosRepository } from './productos.repository';

const aDto = (row: ProductosSelect): ProductoDto => ({
  id: row.id,
  codigo: row.codigo,
  codigoAuxiliar: row.codigo_auxiliar,
  nombre: row.nombre,
  precio: Number(row.precio),
  codigoPorcentajeIva: row.codigo_porcentaje_iva,
  estado: row.estado,
  origen: row.origen,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

@Injectable()
export class ProductosService {
  constructor(private readonly repository: ProductosRepository) {}

  async findAll(tenantId: string, query: QueryCatalogoDto) {
    const { data, total } = await this.repository.findPage(tenantId, query);
    return paginar(data.map(aDto), total, query);
  }

  async findOne(tenantId: string, id: string): Promise<ProductoDto> {
    return this.encontrado(await this.repository.findById(tenantId, id));
  }

  async create(tenantId: string, dto: CreateProductoDto): Promise<ProductoDto> {
    try {
      return aDto(
        await this.repository.create({
          tenant_id: tenantId,
          codigo: dto.codigo,
          codigo_auxiliar: dto.codigoAuxiliar,
          nombre: dto.nombre,
          precio: String(dto.precio),
          codigo_porcentaje_iva: dto.codigoPorcentajeIva,
        }),
      );
    } catch (failure) {
      if (!esDuplicado(failure, 'productos_tenant_codigo_key')) throw failure;
      const actual = await this.repository.findByCodigo(tenantId, dto.codigo);
      throw new ConflictoConDatos('Ya existe un producto con ese código', {
        id: actual?.id,
        estado: actual?.estado,
      });
    }
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateProductoDto,
  ): Promise<ProductoDto> {
    return this.cambiar(tenantId, id, {
      nombre: dto.nombre,
      precio: dto.precio === undefined ? undefined : String(dto.precio),
      codigo_auxiliar: dto.codigoAuxiliar,
      codigo_porcentaje_iva: dto.codigoPorcentajeIva,
    });
  }

  async setEstado(
    tenantId: string,
    id: string,
    estado: EstadoCatalogo,
  ): Promise<ProductoDto> {
    return this.cambiar(tenantId, id, { estado });
  }

  private async cambiar(
    tenantId: string,
    id: string,
    changes: ProductosUpdate,
  ) {
    return this.encontrado(await this.repository.update(tenantId, id, changes));
  }

  private encontrado(row: ProductosSelect | undefined): ProductoDto {
    if (!row) throw new NotFoundException('Producto no encontrado');
    return aDto(row);
  }
}
