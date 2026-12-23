import {
  Body,
  Controller,
  Delete,
  Get,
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
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtPayload, UserRole } from '../auth/dto/auth.dto';
import { ApiKeysService } from './api-keys.service';
import {
  ApiKeyCreadaResponseDto,
  ApiKeyResponseDto,
  CreateApiKeyDto,
} from './dto';

@ApiTags('Integraciones - API Keys')
@ApiBearerAuth('JWT')
@Roles(UserRole.ADMIN)
@Controller('integraciones/api-keys')
export class ApiKeysController {
  constructor(private readonly apiKeysService: ApiKeysService) {}

  @Post()
  @ApiOperation({
    summary: 'Crear una API key (solo ADMIN de un tenant)',
    description:
      'Devuelve la key completa una sola vez: guárdala, no se puede recuperar.',
  })
  @ApiResponse({ status: 201, type: ApiKeyCreadaResponseDto })
  @ApiResponse({ status: 400, description: 'Datos inválidos' })
  @ApiResponse({ status: 403, description: 'Se requiere rol ADMIN y tenant' })
  async create(
    @Body() dto: CreateApiKeyDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<ApiKeyCreadaResponseDto> {
    return this.apiKeysService.create(dto, user);
  }

  @Get()
  @ApiOperation({ summary: 'Listar las API keys del tenant, sin su secreto' })
  @ApiResponse({ status: 200, type: [ApiKeyResponseDto] })
  async findAll(@CurrentUser() user: JwtPayload): Promise<ApiKeyResponseDto[]> {
    return this.apiKeysService.findAll(user);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Revocar una API key, con efecto inmediato' })
  @ApiResponse({ status: 200, type: ApiKeyResponseDto })
  @ApiResponse({ status: 404, description: 'No encontrada o ya revocada' })
  async revoke(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<ApiKeyResponseDto> {
    return this.apiKeysService.revoke(id, user);
  }
}
