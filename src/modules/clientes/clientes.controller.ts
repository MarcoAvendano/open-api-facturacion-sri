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
import { exigirTenant, QueryCatalogoDto } from './dto/catalogo.dto';
import { CreateClienteDto, UpdateClienteDto } from './dto/cliente.dto';
import { ClientesService } from './clientes.service';

/** Sin @AllowApiKey: las API keys no consultan ni modifican el catálogo. */
@ApiTags('Clientes')
@ApiBearerAuth('JWT')
@ApiResponse({ status: 403, description: 'Sin tenant, sin rol o con API key' })
@Controller('clientes')
export class ClientesController {
  constructor(private readonly service: ClientesService) {}

  @Get()
  @ApiOperation({
    summary: 'Listar clientes',
    description: 'Sin `estado`, solo los activos',
  })
  findAll(@Query() query: QueryCatalogoDto, @CurrentUser() user: JwtPayload) {
    return this.service.findAll(exigirTenant(user.tenantId), query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Obtener un cliente' })
  @ApiResponse({ status: 404, description: 'No encontrado' })
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.findOne(exigirTenant(user.tenantId), id);
  }

  @Post()
  @ApiOperation({ summary: 'Crear un cliente' })
  @ApiResponse({
    status: 409,
    description:
      'Ya existe un cliente con esa identificación, con `id` y `estado` del existente',
  })
  create(@Body() dto: CreateClienteDto, @CurrentUser() user: JwtPayload) {
    return this.service.create(exigirTenant(user.tenantId), dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Editar un cliente' })
  @ApiResponse({ status: 404, description: 'No encontrado' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateClienteDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.update(exigirTenant(user.tenantId), id, dto);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Dar de baja un cliente (baja lógica)' })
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
  @ApiOperation({ summary: 'Reactivar un cliente' })
  @ApiResponse({ status: 404, description: 'No encontrado' })
  reactivar(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.service.setEstado(exigirTenant(user.tenantId), id, 'ACTIVO');
  }
}
