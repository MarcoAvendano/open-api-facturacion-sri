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
  ParseEnumPipe,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { PuntosEmisionService } from './puntos-emision.service';
import { EmisoresService } from '../emisores/emisores.service';
import { ambienteDe } from '../emisores/ambiente-emisor';
import { Ambiente } from '../sri/constants';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtPayload, UserRole } from '../auth/dto/auth.dto';
import { Roles } from '../auth/decorators/roles.decorator';
import {
  CreatePuntoEmisionDto,
  UpdatePuntoEmisionDto,
  PuntoEmisionResponseDto,
} from './dto';

@ApiTags('Emisores - Puntos de Emisión')
@ApiBearerAuth('JWT')
@Controller('emisores/puntos-emision')
export class PuntosEmisionController {
  private readonly logger = new Logger(PuntosEmisionController.name);

  constructor(
    private readonly service: PuntosEmisionService,
    private readonly emisoresService: EmisoresService,
  ) {}

  // ========== PUNTOS DE EMISIÓN ==========

  @Get(':emisorId')
  @ApiOperation({ summary: 'Listar puntos de emisión de un emisor' })
  @ApiParam({ name: 'emisorId', description: 'UUID del emisor' })
  @ApiQuery({
    name: 'ambiente',
    required: false,
    enum: Ambiente,
    description: 'Ambiente de los secuenciales. Por defecto, el del emisor',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de puntos de emisión',
    type: [PuntoEmisionResponseDto],
  })
  async findAll(
    @Param('emisorId') emisorId: string,
    @CurrentUser() user: JwtPayload,
    @Query('ambiente', new ParseEnumPipe(Ambiente, { optional: true }))
    ambiente?: Ambiente,
  ): Promise<PuntoEmisionResponseDto[]> {
    // Validar acceso tenant antes de listar
    const emisor = await this.emisoresService.validateEmisorAccess(
      emisorId,
      user,
    );
    return this.service.findAll(emisorId, ambiente ?? ambienteDe(emisor));
  }

  @Get(':emisorId/:puntoEmisionId')
  @ApiOperation({ summary: 'Obtener un punto de emisión específico' })
  @ApiParam({ name: 'emisorId', description: 'UUID del emisor' })
  @ApiParam({
    name: 'puntoEmisionId',
    description: 'UUID del punto de emisión',
  })
  @ApiQuery({
    name: 'ambiente',
    required: false,
    enum: Ambiente,
    description: 'Ambiente de los secuenciales. Por defecto, el del emisor',
  })
  @ApiResponse({
    status: 200,
    description: 'Punto de emisión encontrado',
    type: PuntoEmisionResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Punto de emisión no encontrado' })
  async findOne(
    @Param('emisorId') emisorId: string,
    @Param('puntoEmisionId') puntoEmisionId: string,
    @CurrentUser() user: JwtPayload,
    @Query('ambiente', new ParseEnumPipe(Ambiente, { optional: true }))
    ambiente?: Ambiente,
  ): Promise<PuntoEmisionResponseDto> {
    const emisor = await this.emisoresService.validateEmisorAccess(
      emisorId,
      user,
    );
    return this.service.findOne(
      emisorId,
      puntoEmisionId,
      ambiente ?? ambienteDe(emisor),
    );
  }

  @Post(':emisorId')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({
    summary: 'Crear un nuevo punto de emisión',
    description:
      'Crea un punto de emisión y su establecimiento (si no existe). Inicializa automáticamente los secuenciales para todos los tipos de comprobante.',
  })
  @ApiParam({ name: 'emisorId', description: 'UUID del emisor' })
  @ApiQuery({
    name: 'ambiente',
    required: false,
    enum: Ambiente,
    description: 'Ambiente de los secuenciales. Por defecto, el del emisor',
  })
  @ApiResponse({
    status: 201,
    description: 'Punto de emisión creado',
    type: PuntoEmisionResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Datos inválidos' })
  @ApiResponse({ status: 409, description: 'El punto de emisión ya existe' })
  async create(
    @Param('emisorId') emisorId: string,
    @Body() dto: CreatePuntoEmisionDto,
    @CurrentUser() user: JwtPayload,
    @Query('ambiente', new ParseEnumPipe(Ambiente, { optional: true }))
    ambiente?: Ambiente,
  ): Promise<PuntoEmisionResponseDto> {
    const emisor = await this.emisoresService.validateEmisorAccess(
      emisorId,
      user,
    );
    return this.service.create(emisorId, dto, ambiente ?? ambienteDe(emisor));
  }

  @Put(':emisorId/:puntoEmisionId')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Actualizar un punto de emisión' })
  @ApiParam({ name: 'emisorId', description: 'UUID del emisor' })
  @ApiParam({
    name: 'puntoEmisionId',
    description: 'UUID del punto de emisión',
  })
  @ApiQuery({
    name: 'ambiente',
    required: false,
    enum: Ambiente,
    description: 'Ambiente de los secuenciales. Por defecto, el del emisor',
  })
  @ApiResponse({
    status: 200,
    description: 'Punto de emisión actualizado',
    type: PuntoEmisionResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Punto de emisión no encontrado' })
  async update(
    @Param('emisorId') emisorId: string,
    @Param('puntoEmisionId') puntoEmisionId: string,
    @Body() dto: UpdatePuntoEmisionDto,
    @CurrentUser() user: JwtPayload,
    @Query('ambiente', new ParseEnumPipe(Ambiente, { optional: true }))
    ambiente?: Ambiente,
  ): Promise<PuntoEmisionResponseDto> {
    const emisor = await this.emisoresService.validateEmisorAccess(
      emisorId,
      user,
    );
    return this.service.update(
      emisorId,
      puntoEmisionId,
      dto,
      ambiente ?? ambienteDe(emisor),
    );
  }

  @Delete(':emisorId/:puntoEmisionId')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({
    summary: 'Inactivar un punto de emisión (eliminación lógica)',
  })
  @ApiParam({ name: 'emisorId', description: 'UUID del emisor' })
  @ApiParam({
    name: 'puntoEmisionId',
    description: 'UUID del punto de emisión',
  })
  @ApiQuery({
    name: 'ambiente',
    required: false,
    enum: Ambiente,
    description: 'Ambiente de los secuenciales. Por defecto, el del emisor',
  })
  @ApiResponse({
    status: 200,
    description: 'Punto de emisión inactivado',
    type: PuntoEmisionResponseDto,
  })
  @ApiResponse({ status: 400, description: 'El punto ya está inactivo' })
  @ApiResponse({ status: 404, description: 'Punto de emisión no encontrado' })
  async delete(
    @Param('emisorId') emisorId: string,
    @Param('puntoEmisionId') puntoEmisionId: string,
    @CurrentUser() user: JwtPayload,
    @Query('ambiente', new ParseEnumPipe(Ambiente, { optional: true }))
    ambiente?: Ambiente,
  ): Promise<PuntoEmisionResponseDto> {
    const emisor = await this.emisoresService.validateEmisorAccess(
      emisorId,
      user,
    );
    return this.service.delete(
      emisorId,
      puntoEmisionId,
      ambiente ?? ambienteDe(emisor),
    );
  }
}
