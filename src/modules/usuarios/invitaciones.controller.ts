import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../auth/dto/auth.dto';
import {
  AceptarInvitacionDto,
  CreateInvitacionDto,
  InvitacionCreadaResponseDto,
  InvitacionPublicaResponseDto,
  InvitacionResponseDto,
  TokenInvitacionDto,
} from './dto';
import { InvitacionesService } from './invitaciones.service';

@ApiTags('Invitaciones')
@ApiBearerAuth('JWT')
@Roles(UserRole.SUPERADMIN)
@Controller('invitaciones')
export class InvitacionesController {
  constructor(private readonly invitacionesService: InvitacionesService) {}

  @Post()
  @ApiOperation({
    summary: 'Invitar a un usuario (solo SUPERADMIN)',
    description:
      'Devuelve el token del enlace una sola vez. Vence a las 72 horas.',
  })
  @ApiResponse({ status: 201, type: InvitacionCreadaResponseDto })
  @ApiResponse({ status: 409, description: 'Email ya registrado o invitado' })
  create(
    @Body() dto: CreateInvitacionDto,
    @CurrentUser('sub') userId: string,
  ): Promise<InvitacionCreadaResponseDto> {
    return this.invitacionesService.create(dto, userId);
  }

  @Get()
  @ApiOperation({ summary: 'Listar invitaciones pendientes y vencidas' })
  @ApiResponse({ status: 200, type: [InvitacionResponseDto] })
  findPending(): Promise<InvitacionResponseDto[]> {
    return this.invitacionesService.findPending();
  }

  @Post(':id/regenerar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generar otro enlace; el anterior deja de servir' })
  @ApiResponse({ status: 200, type: InvitacionCreadaResponseDto })
  @ApiResponse({ status: 404, description: 'No encontrada o ya resuelta' })
  renew(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<InvitacionCreadaResponseDto> {
    return this.invitacionesService.renew(id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Anular una invitación pendiente' })
  @ApiResponse({ status: 204 })
  @ApiResponse({ status: 404, description: 'No encontrada o ya resuelta' })
  cancel(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.invitacionesService.cancel(id);
  }
}

/** Para la persona invitada. El token va en el cuerpo: la URL queda en logs. */
@ApiTags('Invitaciones')
@Public()
@Throttle({ default: { limit: 10, ttl: 60000 } })
@Controller('invitaciones')
export class InvitacionesPublicasController {
  constructor(private readonly invitacionesService: InvitacionesService) {}

  @Post('consultar')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Ver los datos de una invitación con su token' })
  @ApiResponse({ status: 200, type: InvitacionPublicaResponseDto })
  @ApiResponse({ status: 404, description: 'Inválida, usada o vencida' })
  inspect(
    @Body() { token }: TokenInvitacionDto,
  ): Promise<InvitacionPublicaResponseDto> {
    return this.invitacionesService.inspect(token);
  }

  @Post('aceptar')
  @ApiOperation({ summary: 'Crear la cuenta con una contraseña propia' })
  @ApiResponse({ status: 201, type: InvitacionPublicaResponseDto })
  @ApiResponse({ status: 404, description: 'Inválida, usada o vencida' })
  @ApiResponse({ status: 409, description: 'El email ya tiene una cuenta' })
  accept(
    @Body() dto: AceptarInvitacionDto,
  ): Promise<InvitacionPublicaResponseDto> {
    return this.invitacionesService.accept(dto);
  }
}
