import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Logger,
  Query,
  ParseUUIDPipe,
  ForbiddenException,
  BadRequestException,
  Header,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiProduces,
} from '@nestjs/swagger';
import { EmisoresService } from './emisores.service';
import { LOGO_MAX_BYTES } from './logo';
import { LogoDemasiadoGrandeInterceptor } from './logo-demasiado-grande.interceptor';
import {
  CreateEmisorDto,
  UpdateEmisorDto,
  EmisorResponseDto,
  QueryEmisoresDto,
  PaginatedEmisoresResponseDto,
} from './dto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtPayload, UserRole } from '../auth/dto/auth.dto';
import { Roles } from '../auth/decorators/roles.decorator';
import { AllowApiKey } from '../integraciones/decorators/allow-api-key.decorator';

@ApiTags('Emisores')
@ApiBearerAuth('JWT')
@Controller('emisores')
export class EmisoresController {
  private readonly logger = new Logger(EmisoresController.name);

  constructor(private readonly emisoresService: EmisoresService) {}

  @Get()
  @AllowApiKey()
  @ApiOperation({ summary: 'Listar emisores con paginación keyset' })
  @ApiResponse({
    status: 200,
    description: 'Lista paginada de emisores',
    type: PaginatedEmisoresResponseDto,
  })
  async findAll(
    @Query() query: QueryEmisoresDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<PaginatedEmisoresResponseDto> {
    // SUPERADMIN ve todos, otros ven solo los de su tenant
    if (user.rol === UserRole.SUPERADMIN) {
      return this.emisoresService.findAll(query);
    }
    return this.emisoresService.findAllByTenant(user.tenantId!, query);
  }

  @Get(':id')
  @AllowApiKey()
  @ApiOperation({ summary: 'Obtener un emisor por ID' })
  @ApiResponse({
    status: 200,
    description: 'Emisor encontrado',
    type: EmisorResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Emisor no encontrado' })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<EmisorResponseDto> {
    return this.emisoresService.findOneSecured(id, user);
  }

  @Post()
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Crear un nuevo emisor' })
  @ApiResponse({
    status: 201,
    description: 'Emisor creado',
    type: EmisorResponseDto,
  })
  @ApiResponse({ status: 400, description: 'RUC ya existe' })
  @ApiResponse({ status: 403, description: 'Requiere ADMIN o SUPERADMIN' })
  @ApiResponse({ status: 409, description: 'El tenant ya tiene un emisor' })
  async create(
    @Body() dto: CreateEmisorDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<EmisorResponseDto> {
    // Si no es SUPERADMIN, siempre en su propio tenant
    if (user.rol !== UserRole.SUPERADMIN) {
      if (!user.tenantId) {
        throw new ForbiddenException(
          'Solo SUPERADMIN puede crear emisores sin pertenecer a un tenant',
        );
      }
      dto.tenantId = user.tenantId;
    }
    return this.emisoresService.create(dto);
  }

  @Put(':id')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({
    summary: 'Actualizar un emisor',
    description:
      'SUPERADMIN puede enviar tenantId para asignar un emisor sin tenant a un tenant activo. No permite cambiar ni quitar el tenant.',
  })
  @ApiResponse({
    status: 200,
    description: 'Emisor actualizado',
    type: EmisorResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'El emisor ya pertenece a otro tenant',
  })
  @ApiResponse({
    status: 403,
    description: 'Sin acceso, o requiere ADMIN o SUPERADMIN',
  })
  @ApiResponse({ status: 409, description: 'El tenant ya tiene un emisor' })
  @ApiResponse({
    status: 404,
    description: 'Emisor no encontrado, o tenant no encontrado o inactivo',
  })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateEmisorDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<EmisorResponseDto> {
    // Verificar acceso al emisor antes de actualizar
    await this.emisoresService.findOneSecured(id, user);
    if (dto.tenantId != null && user.rol !== UserRole.SUPERADMIN) {
      throw new ForbiddenException('Solo SUPERADMIN puede asignar el tenant');
    }
    return this.emisoresService.update(id, dto);
  }

  @Get(':id/logo')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Descargar el logo del emisor' })
  @ApiProduces('image/png', 'image/jpeg')
  @ApiResponse({
    status: 200,
    description: 'Bytes de la imagen',
    schema: { type: 'string', format: 'binary' },
  })
  @ApiResponse({ status: 403, description: 'Sin acceso al emisor' })
  @ApiResponse({ status: 404, description: 'El emisor no tiene logo' })
  async getLogo(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<StreamableFile> {
    await this.emisoresService.findOneSecured(id, user);
    const { contenido, tipo } = await this.emisoresService.getLogo(id);
    return new StreamableFile(contenido, {
      type: tipo,
      length: contenido.length,
    });
  }

  @Put(':id/logo')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @UseInterceptors(
    LogoDemasiadoGrandeInterceptor,
    FileInterceptor('logo', {
      storage: memoryStorage(),
      // Multer corta al alcanzar el límite, no al pasarlo
      limits: { fileSize: LOGO_MAX_BYTES + 1 },
    }),
  )
  @ApiOperation({ summary: 'Subir o reemplazar el logo del emisor' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['logo'],
      properties: {
        logo: {
          type: 'string',
          format: 'binary',
          description: 'PNG o JPEG de hasta 1 MB',
        },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Logo guardado',
    type: EmisorResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Falta el archivo, no es PNG o JPEG, o supera 1 MB',
  })
  @ApiResponse({
    status: 403,
    description: 'Sin acceso, o requiere ADMIN o SUPERADMIN',
  })
  @ApiResponse({ status: 404, description: 'Emisor no encontrado' })
  async uploadLogo(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() logo: Express.Multer.File | undefined,
    @CurrentUser() user: JwtPayload,
  ): Promise<EmisorResponseDto> {
    await this.emisoresService.findOneSecured(id, user);
    if (!logo) {
      throw new BadRequestException('No se proporcionó ningún archivo');
    }
    return this.emisoresService.saveLogo(id, logo.buffer);
  }

  @Delete(':id/logo')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Quitar el logo del emisor' })
  @ApiResponse({
    status: 200,
    description: 'Emisor sin logo',
    type: EmisorResponseDto,
  })
  @ApiResponse({
    status: 403,
    description: 'Sin acceso, o requiere ADMIN o SUPERADMIN',
  })
  @ApiResponse({ status: 404, description: 'Emisor no encontrado' })
  async deleteLogo(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<EmisorResponseDto> {
    await this.emisoresService.findOneSecured(id, user);
    return this.emisoresService.deleteLogo(id);
  }

  @Delete(':id')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Inactivar un emisor (eliminación lógica)' })
  @ApiResponse({
    status: 200,
    description: 'Emisor inactivado',
    type: EmisorResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Emisor ya está inactivo' })
  @ApiResponse({ status: 403, description: 'Requiere ADMIN o SUPERADMIN' })
  @ApiResponse({ status: 404, description: 'Emisor no encontrado' })
  async delete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<EmisorResponseDto> {
    await this.emisoresService.findOneSecured(id, user);
    return this.emisoresService.delete(id);
  }
}
