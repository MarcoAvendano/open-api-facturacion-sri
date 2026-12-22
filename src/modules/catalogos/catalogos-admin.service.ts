import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import type { CatalogoRetencionesSelect } from '../../database/schema';
import { CatalogosRepository } from './catalogos.repository';
import { CatalogoValidatorService } from '../sri/services/catalogo-validator.service';
import type {
  CreateRetencionDto,
  RetencionResponseDto,
  UpdateRetencionDto,
} from './dto/catalogo-retencion.dto';

@Injectable()
export class CatalogosAdminService {
  private readonly logger = new Logger(CatalogosAdminService.name);

  constructor(
    private readonly repository: CatalogosRepository,
    private readonly catalogoValidator: CatalogoValidatorService,
  ) {}

  async findAllRetenciones(includeInactive = false) {
    const rows = await this.repository.findAll(includeInactive);
    return rows.map((row) => this.mapRow(row));
  }

  async findRetencionById(id: string) {
    return this.mapRow(await this.getRetencion(id));
  }

  private async getRetencion(id: string): Promise<CatalogoRetencionesSelect> {
    const retencion = await this.repository.findById(id);
    if (!retencion) {
      throw new NotFoundException(`Retención con id ${id} no encontrada`);
    }
    return retencion;
  }

  async createRetencion(dto: CreateRetencionDto) {
    if (await this.repository.existsByCodigo(dto.tipo, dto.codigo)) {
      throw new ConflictException(
        `Ya existe una retención con tipo ${dto.tipo} y código ${dto.codigo}`,
      );
    }

    const retencion = await this.repository.create({
      tipo: dto.tipo,
      codigo: dto.codigo,
      descripcion: dto.descripcion,
      porcentaje: dto.porcentaje,
      vigente_desde: dto.vigenteDesde ?? new Date().toISOString().split('T')[0],
      vigente_hasta: dto.vigenteHasta ?? null,
      activo: dto.activo ?? true,
    });

    await this.catalogoValidator.forceRefreshCache();
    this.logger.log(
      `Retención creada: ${dto.tipo}-${dto.codigo} (${dto.porcentaje}%)`,
    );

    return this.mapRow(retencion);
  }

  async updateRetencion(id: string, dto: UpdateRetencionDto) {
    const current = await this.getRetencion(id);

    const changes = {
      descripcion: dto.descripcion,
      porcentaje: dto.porcentaje,
      vigente_desde: dto.vigenteDesde,
      vigente_hasta: dto.vigenteHasta,
      activo: dto.activo,
    };

    if (Object.values(changes).every((value) => value === undefined)) {
      return this.mapRow(current);
    }

    const retencion = await this.repository.update(id, changes);

    await this.catalogoValidator.forceRefreshCache();
    this.logger.log(`Retención actualizada: id=${id}`);

    return this.mapRow(retencion);
  }

  async deleteRetencion(id: string): Promise<void> {
    await this.getRetencion(id);
    await this.repository.update(id, { activo: false });

    await this.catalogoValidator.forceRefreshCache();
    this.logger.log(`Retención desactivada (soft delete): id=${id}`);
  }

  private mapRow(r: CatalogoRetencionesSelect): RetencionResponseDto {
    return {
      id: r.id,
      tipo: r.tipo,
      codigo: r.codigo,
      descripcion: r.descripcion,
      porcentaje: parseFloat(r.porcentaje),
      vigenteDesde: r.vigente_desde.toISOString(),
      vigenteHasta: r.vigente_hasta?.toISOString() ?? null,
      activo: r.activo as boolean,
      createdAt: r.created_at?.toISOString() as string,
      updatedAt: r.updated_at?.toISOString() as string,
    };
  }
}
