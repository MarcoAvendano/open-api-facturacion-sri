import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtPayload, UserRole } from '../auth/dto/auth.dto';
import { exigirTenant, QueryCatalogoDto } from '../clientes/dto/catalogo.dto';
import { CreateProductoDto, UpdateProductoDto } from './dto/producto.dto';
import { ProductosService } from './productos.service';

/** Sin @AllowApiKey: las API keys no consultan ni modifican el catálogo. */
@ApiTags('Productos')
@ApiBearerAuth('JWT')
@ApiResponse({ status: 403, description: 'Sin tenant, sin rol o con API key' })
@Controller('productos')
export class ProductosController {
  constructor(private readonly service: ProductosService) {}

  @Get()
  @ApiOperation({
    summary: 'Listar productos',
    description: 'Sin `estado`, solo los activos',
  })
  findAll(@Query() query: QueryCatalogoDto, @CurrentUser() user: JwtPayload) {
    return this.service.findAll(exigirTenant(user.tenantId), query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Obtener un producto' })
  @ApiResponse({ status: 404, description: 'No encontrado' })
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.findOne(exigirTenant(user.tenantId), id);
  }

  @Post()
  @ApiOperation({ summary: 'Crear un producto' })
  @ApiResponse({
    status: 409,
    description:
      'Ya existe un producto con ese código, con `id` y `estado` del existente',
  })
  create(@Body() dto: CreateProductoDto, @CurrentUser() user: JwtPayload) {
    return this.service.create(exigirTenant(user.tenantId), dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Editar un producto' })
  @ApiResponse({ status: 404, description: 'No encontrado' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductoDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.update(exigirTenant(user.tenantId), id, dto);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Dar de baja un producto (baja lógica)' })
  @ApiResponse({ status: 404, description: 'No encontrado' })
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.setEstado(exigirTenant(user.tenantId), id, 'INACTIVO');
  }

  @Post(':id/reactivar')
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reactivar un producto' })
  @ApiResponse({ status: 404, description: 'No encontrado' })
  reactivar(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.setEstado(exigirTenant(user.tenantId), id, 'ACTIVO');
  }
}
