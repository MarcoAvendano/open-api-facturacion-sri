import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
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
import {
  PaginatedUsuariosResponseDto,
  QueryUsuariosDto,
  UpdateUsuarioDto,
  UsuarioResponseDto,
} from './dto';
import { UsuariosService } from './usuarios.service';

@ApiTags('Usuarios')
@ApiBearerAuth('JWT')
@Roles(UserRole.SUPERADMIN)
@Controller('usuarios')
export class UsuariosController {
  constructor(private readonly usuariosService: UsuariosService) {}

  @Get()
  @ApiOperation({ summary: 'Listar usuarios por email (solo SUPERADMIN)' })
  @ApiResponse({ status: 200, type: PaginatedUsuariosResponseDto })
  findAll(
    @Query() query: QueryUsuariosDto,
  ): Promise<PaginatedUsuariosResponseDto> {
    return this.usuariosService.findAll(query);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Cambiar rol, tenant o estado de un usuario (solo SUPERADMIN)',
    description: 'El cambio se aplica de inmediato a las sesiones abiertas.',
  })
  @ApiResponse({ status: 200, type: UsuarioResponseDto })
  @ApiResponse({ status: 400, description: 'Cambio no permitido' })
  @ApiResponse({ status: 404, description: 'Usuario o tenant no encontrado' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUsuarioDto,
    @CurrentUser() actor: JwtPayload,
  ): Promise<UsuarioResponseDto> {
    return this.usuariosService.update(id, dto, actor);
  }
}
