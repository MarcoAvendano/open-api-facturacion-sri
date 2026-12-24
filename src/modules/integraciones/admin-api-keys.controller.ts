import {
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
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
import { UserRole } from '../auth/dto/auth.dto';
import { AdminApiKeysService } from './admin-api-keys.service';
import {
  AdminApiKeyResponseDto,
  PaginatedApiKeysResponseDto,
  QueryApiKeysDto,
} from './dto';

/** Sin alta: solo el ADMIN de cada tenant crea sus keys y ve su secreto. */
@ApiTags('Administración - API Keys')
@ApiBearerAuth('JWT')
@Roles(UserRole.SUPERADMIN)
@Controller('admin/api-keys')
export class AdminApiKeysController {
  constructor(private readonly adminApiKeysService: AdminApiKeysService) {}

  @Get()
  @ApiOperation({
    summary: 'Listar las API keys de todos los tenants (solo SUPERADMIN)',
  })
  @ApiResponse({ status: 200, type: PaginatedApiKeysResponseDto })
  findAll(
    @Query() query: QueryApiKeysDto,
  ): Promise<PaginatedApiKeysResponseDto> {
    return this.adminApiKeysService.findAll(query);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Revocar una API key, con efecto inmediato' })
  @ApiResponse({ status: 200, type: AdminApiKeyResponseDto })
  @ApiResponse({ status: 404, description: 'No encontrada o ya revocada' })
  revoke(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('sub') actorId: string,
  ): Promise<AdminApiKeyResponseDto> {
    return this.adminApiKeysService.revoke(id, actorId);
  }
}
