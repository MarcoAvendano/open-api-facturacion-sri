import {
  Controller,
  Post,
  Get,
  Patch,
  Body,
  Param,
  Query,
  Res,
  HttpCode,
  HttpStatus,
  Logger,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  UseInterceptors,
  UploadedFile,
  UseGuards,
  ParseUUIDPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiBody,
  ApiBearerAuth,
  ApiConsumes,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { SriService } from './sri.service';
import { EmisoresService } from '../emisores/emisores.service';
import { ambienteDe } from '../emisores/ambiente-emisor';
import { EventOwnerService } from '../../common/events/event-owner.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtPayload, UserRole } from '../auth/dto/auth.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ConfigService } from '@nestjs/config';
import {
  extractAmbienteFromClaveAcceso,
  extractRucFromClaveAcceso,
} from './utils/clave-acceso.utils';
import { AllowApiKey } from '../integraciones/decorators/allow-api-key.decorator';
import type { Ambiente } from './constants';
import { RideService } from './services/ride.service';
import { EmisorDeTenantService } from './services/emisor-de-tenant.service';
import type { ContextoEmision } from './interfaces/contexto-emision';
import { DuplicadoInterceptor } from './referencias/duplicado.interceptor';
import {
  CreateFacturaDto,
  EmitirFacturaDto,
  FacturaResponseDto,
  SincronizarComprobanteResponseDto,
  CreateNotaCreditoDto,
  NotaCreditoResponseDto,
  CreateNotaDebitoDto,
  NotaDebitoResponseDto,
  CreateRetencionDto,
  RetencionResponseDto,
  CreateGuiaRemisionDto,
  GuiaRemisionResponseDto,
  EmisionEncoladaResponseDto,
} from './dto';
import {
  QueryComprobantesDto,
  PaginatedComprobantesDto,
  ComprobanteDetalladoDto,
} from './dto/query-comprobantes.dto';
import { RespuestaAnulacionDto } from './dto/anulacion-receptor.dto';

const CONFLICTO_REFERENCIA =
  '`referenciaExterna` usada con otros datos, o emisión en curso o de resultado incierto (con `claveAcceso` si se conoce)';

@ApiTags('SRI - Facturación Electrónica')
@ApiBearerAuth('JWT')
@Controller('sri')
export class SriController {
  private readonly logger = new Logger(SriController.name);

  constructor(
    private readonly sriService: SriService,
    private readonly emisoresService: EmisoresService,
    private readonly configService: ConfigService,
    private readonly rideService: RideService,
    private readonly ownerService: EventOwnerService,
    private readonly emisorDeTenant: EmisorDeTenantService,
  ) {}

  /**
   * Extrae el RUC del emisor desde una clave de acceso (posiciones 10-23)
   * y valida que el usuario actual tenga acceso a ese emisor.
   * Usa utilidad validada en lugar de substring crudo
   */
  private async validateClaveAccesoAccess(
    claveAcceso: string,
    user: JwtPayload,
  ): Promise<void> {
    const rucEmisor = extractRucFromClaveAcceso(claveAcceso);
    await this.emisoresService.validateRucAccess(rucEmisor, user);
    if (this.esDeOtroAmbiente(claveAcceso, user)) {
      throw new ForbiddenException(
        'La API key no tiene acceso a este ambiente',
      );
    }
  }

  private esDeOtroAmbiente(claveAcceso: string, user: JwtPayload): boolean {
    return (
      !!user.apiKey &&
      (extractAmbienteFromClaveAcceso(claveAcceso) as Ambiente) !==
        user.apiKey.ambiente
    );
  }

  /**
   * Sin `ambiente`, el comprobante se emite en el de la API key o, sin key, en
   * el del emisor. Una API key no puede pedir otro.
   */
  private async validateEmisionAccess(
    dto: { emisor?: { ruc: string }; ambiente?: Ambiente },
    user: JwtPayload,
  ): Promise<void> {
    // La validación del cuerpo admite omitirlo; solo la factura con key puede
    if (!dto.emisor) {
      throw new BadRequestException(['emisor es obligatorio']);
    }
    const emisor = await this.emisoresService.validateRucAccess(
      dto.emisor.ruc,
      user,
    );
    dto.ambiente ||= user.apiKey?.ambiente ?? ambienteDe(emisor);
    if (user.apiKey && dto.ambiente !== user.apiKey.ambiente) {
      throw new ForbiddenException(
        'La API key no tiene acceso a este ambiente',
      );
    }
  }

  /** Vacío sin API key. Sale de la sesión, nunca del cuerpo. */
  private contextoDe(user: JwtPayload): [ContextoEmision?] {
    return user.apiKey ? [{ porApiKey: true }] : [];
  }

  /**
   * Solo SUPERADMIN y el tenant dueño del emisor pueden anular. Más estricto
   * que `validateRucAccess`: sin dueño conocido o sin tenant, solo SUPERADMIN.
   */
  private async puedeAnular(
    claveAcceso: string,
    user: JwtPayload,
  ): Promise<boolean> {
    if (user.rol === UserRole.SUPERADMIN) return true;
    if (!user.tenantId) return false;
    const owner = await this.ownerService.resolve({ claveAcceso });
    return owner?.tenantId === user.tenantId;
  }

  private async validateAnulacionAccess(
    claveAcceso: string,
    user: JwtPayload,
  ): Promise<void> {
    await this.validateClaveAccesoAccess(claveAcceso, user);
    if (!(await this.puedeAnular(claveAcceso, user))) {
      throw new ForbiddenException('No tienes acceso a este emisor');
    }
  }

  /** Una solicitud ajena o de otro ambiente responde como una inexistente. */
  private async findSolicitudAnulacion(solicitudId: string, user: JwtPayload) {
    const solicitud =
      await this.sriService.consultarSolicitudAnulacion(solicitudId);
    const clave = solicitud.comprobanteClaveAcceso;
    if (
      !(await this.puedeAnular(clave, user)) ||
      this.esDeOtroAmbiente(clave, user)
    ) {
      throw new BadRequestException(`Solicitud ${solicitudId} no encontrada`);
    }
    return solicitud;
  }

  @Post('emitir/factura')
  @AllowApiKey()
  @UseInterceptors(DuplicadoInterceptor)
  @ApiResponse({ status: 409, description: CONFLICTO_REFERENCIA })
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 10, ttl: 60000 } }) // 10 facturas/min por IP
  @ApiOperation({
    summary: 'Emitir factura electrónica',
    description: 'Genera, firma y envía factura al SRI',
  })
  @ApiBody({ type: EmitirFacturaDto })
  @ApiResponse({
    status: 201,
    description:
      'Factura encolada para procesamiento asíncrono (según configuración del servidor)',
    type: EmisionEncoladaResponseDto,
  })
  @ApiResponse({
    status: 200,
    description:
      'Factura procesada sincronamente (según configuración del servidor)',
    type: FacturaResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Datos inválidos' })
  @ApiResponse({
    status: 422,
    description:
      'Al omitir `emisor` con API key, no hay un único emisor y punto de emisión activos',
  })
  async emitirFactura(
    @Body() dto: EmitirFacturaDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<EmisionEncoladaResponseDto | FacturaResponseDto> {
    this.logger.log(`POST /sri/emitir/factura`);
    let [contexto] = this.contextoDe(user);
    if (dto.emisor === undefined && user.apiKey) {
      dto.emisor = await this.emisorDeTenant.completar(user.tenantId);
      contexto = { ...contexto, emisorCompletado: true };
    }
    // Validar que el RUC del emisor pertenece al tenant del usuario
    await this.validateEmisionAccess(dto, user);
    return this.sriService.emitirFactura(
      dto as CreateFacturaDto,
      ...(contexto ? [contexto] : []),
    );
  }

  @Post('emitir/nota-credito')
  @AllowApiKey()
  @UseInterceptors(DuplicadoInterceptor)
  @ApiResponse({ status: 409, description: CONFLICTO_REFERENCIA })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Emitir nota de crédito electrónica',
    description: 'Genera, firma y envía nota de crédito al SRI',
  })
  @ApiBody({ type: CreateNotaCreditoDto })
  @ApiResponse({
    status: 201,
    description:
      'Nota de crédito encolada para procesamiento asíncrono (según configuración)',
    type: EmisionEncoladaResponseDto,
  })
  @ApiResponse({
    status: 200,
    description:
      'Nota de crédito procesada sincronamente (según configuración)',
    type: NotaCreditoResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Datos inválidos' })
  async emitirNotaCredito(
    @Body() dto: CreateNotaCreditoDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<EmisionEncoladaResponseDto | NotaCreditoResponseDto> {
    this.logger.log(`POST /sri/emitir/nota-credito`);
    await this.validateEmisionAccess(dto, user);
    return this.sriService.emitirNotaCredito(dto, ...this.contextoDe(user));
  }

  @Post('emitir/nota-debito')
  @AllowApiKey()
  @UseInterceptors(DuplicadoInterceptor)
  @ApiResponse({ status: 409, description: CONFLICTO_REFERENCIA })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Emitir nota de débito electrónica',
    description: 'Genera, firma y envía nota de débito al SRI',
  })
  @ApiBody({ type: CreateNotaDebitoDto })
  @ApiResponse({
    status: 201,
    description:
      'Nota de débito encolada para procesamiento asíncrono (según configuración)',
    type: EmisionEncoladaResponseDto,
  })
  @ApiResponse({
    status: 200,
    description: 'Nota de débito procesada sincronamente (según configuración)',
    type: NotaDebitoResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Datos inválidos' })
  async emitirNotaDebito(
    @Body() dto: CreateNotaDebitoDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<EmisionEncoladaResponseDto | NotaDebitoResponseDto> {
    this.logger.log(`POST /sri/emitir/nota-debito`);
    await this.validateEmisionAccess(dto, user);
    return this.sriService.emitirNotaDebito(dto, ...this.contextoDe(user));
  }

  @Post('emitir/retencion')
  @AllowApiKey()
  @UseInterceptors(DuplicadoInterceptor)
  @ApiResponse({ status: 409, description: CONFLICTO_REFERENCIA })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Emitir comprobante de retención electrónico',
    description: 'Genera, firma y envía comprobante de retención al SRI',
  })
  @ApiBody({ type: CreateRetencionDto })
  @ApiResponse({
    status: 201,
    description:
      'Retención encolada para procesamiento asíncrono (según configuración)',
    type: EmisionEncoladaResponseDto,
  })
  @ApiResponse({
    status: 200,
    description: 'Retención procesada sincronamente (según configuración)',
    type: RetencionResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Datos inválidos' })
  async emitirRetencion(
    @Body() dto: CreateRetencionDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<EmisionEncoladaResponseDto | RetencionResponseDto> {
    this.logger.log(`POST /sri/emitir/retencion`);
    await this.validateEmisionAccess(dto, user);
    return this.sriService.emitirRetencion(dto, ...this.contextoDe(user));
  }

  @Post('emitir/guia-remision')
  @AllowApiKey()
  @UseInterceptors(DuplicadoInterceptor)
  @ApiResponse({ status: 409, description: CONFLICTO_REFERENCIA })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Emitir guía de remisión electrónica',
    description: 'Genera, firma y envía guía de remisión al SRI',
  })
  @ApiBody({ type: CreateGuiaRemisionDto })
  @ApiResponse({
    status: 201,
    description:
      'Guía de remisión encolada para procesamiento asíncrono (según configuración)',
    type: EmisionEncoladaResponseDto,
  })
  @ApiResponse({
    status: 200,
    description:
      'Guía de remisión procesada sincronamente (según configuración)',
    type: GuiaRemisionResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Datos inválidos' })
  async emitirGuiaRemision(
    @Body() dto: CreateGuiaRemisionDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<EmisionEncoladaResponseDto | GuiaRemisionResponseDto> {
    this.logger.log(`POST /sri/emitir/guia-remision`);
    await this.validateEmisionAccess(dto, user);
    return this.sriService.emitirGuiaRemision(dto, ...this.contextoDe(user));
  }

  @Get('autorizar/:claveAcceso')
  @AllowApiKey()
  @UseGuards(JwtAuthGuard)
  @ApiOperation({
    summary: 'Consultar autorización',
    description: 'Consulta el estado de autorización por clave de acceso',
  })
  @ApiParam({
    name: 'claveAcceso',
    description: 'Clave de acceso de 49 dígitos',
  })
  @ApiResponse({
    status: 200,
    description: 'Estado de autorización',
    type: FacturaResponseDto,
  })
  async consultarAutorizacion(
    @Param('claveAcceso') claveAcceso: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<FacturaResponseDto> {
    this.logger.log(`GET /sri/autorizar/${claveAcceso}`);
    await this.validateClaveAccesoAccess(claveAcceso, user);
    return this.sriService.consultarAutorizacion(claveAcceso);
  }

  @Post('preview/factura')
  @AllowApiKey()
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Vista previa de factura XML',
    description: 'Genera XML sin firmar ni enviar',
  })
  @ApiBody({ type: CreateFacturaDto })
  @ApiResponse({
    status: 200,
    description: 'XML de la factura',
  })
  async previewFactura(
    @Body() dto: CreateFacturaDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<{ xml: string }> {
    this.logger.log('POST /sri/preview/factura');
    await this.validateEmisionAccess(dto, user);
    const xml = await this.sriService.generarXmlPreview(dto);
    return { xml };
  }

  @Post('validar')
  @AllowApiKey()
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Validar XML firmado (Upload Archivo)',
    description: 'Valida estructura del XML subiendo el archivo físico (.xml)',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'Archivo XML firmado a validar',
        },
      },
    },
  })
  @UseInterceptors(FileInterceptor('file'))
  async validarXml(
    @UploadedFile() file: Express.Multer.File,
  ): Promise<{ valido: boolean; errores: string[] }> {
    this.logger.log('POST /sri/validar (File Upload)');

    if (!file) {
      return {
        valido: false,
        errores: [
          'No se ha adjuntado ningún archivo XML. El campo debe llamarse "file".',
        ],
      };
    }

    const xml = file.buffer.toString('utf-8');
    return this.sriService.validarXml(xml);
  }

  @Post('debug/factura-firmada')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Debug: Generar factura firmada sin enviar',
    description: 'Genera XML firmado para debugging sin enviarlo al SRI',
  })
  @ApiBody({ type: CreateFacturaDto })
  async debugFacturaFirmada(
    @Body() dto: CreateFacturaDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<{
    claveAcceso: string;
    xmlSinFirma: string;
    xmlFirmado: string;
  }> {
    this.logger.log('POST /sri/debug/factura-firmada');
    if (this.configService.get('nodeEnv') === 'production') {
      throw new ForbiddenException('Endpoint deshabilitado en producción');
    }
    if (user.rol !== UserRole.SUPERADMIN) {
      throw new ForbiddenException('Solo SUPERADMIN puede usar este endpoint');
    }
    await this.validateEmisionAccess(dto, user);
    return this.sriService.generarFacturaFirmadaDebug(dto);
  }

  // ==========================================
  // CONSULTA DE COMPROBANTES
  // ==========================================

  @Get('comprobantes')
  @AllowApiKey()
  @ApiOperation({
    summary: 'Listar comprobantes',
    description:
      'Obtiene lista paginada de comprobantes con filtros opcionales',
  })
  @ApiResponse({ status: 200, description: 'Lista de comprobantes' })
  @ApiResponse({
    status: 403,
    description: 'La API key no tiene acceso a este ambiente',
  })
  async listarComprobantes(
    @Query() query: QueryComprobantesDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<PaginatedComprobantesDto> {
    this.logger.log('GET /sri/comprobantes');
    if (
      user.apiKey &&
      query.ambiente &&
      query.ambiente !== user.apiKey.ambiente
    ) {
      throw new ForbiddenException(
        'La API key no tiene acceso a este ambiente',
      );
    }
    const soloAmbiente = user.apiKey && { ambiente: user.apiKey.ambiente };

    if (user.rol !== UserRole.SUPERADMIN) {
      if (query.rucEmisor) {
        // Validar que el rucEmisor pertenece al tenant del usuario
        await this.emisoresService.validateRucAccess(query.rucEmisor, user);
      } else {
        // Sin rucEmisor explícito: restringir a emisores del tenant. Sin
        // tenant no hay ninguno propio
        const emisoresDelTenant = user.tenantId
          ? await this.emisoresService.findByTenantId(user.tenantId)
          : [];
        if (!emisoresDelTenant || emisoresDelTenant.length === 0) {
          return {
            data: [],
            meta: {
              total: 0,
              page: 1,
              limit: query.limit || 20,
              totalPages: 0,
            },
          };
        }
        // Pasar IDs de emisores al servicio para filtro directo
        return this.sriService.listarComprobantes({
          ...query,
          emisorIds: emisoresDelTenant.map((e) => e.id),
          ...soloAmbiente,
        });
      }
    }

    return this.sriService.listarComprobantes(
      soloAmbiente ? { ...query, ...soloAmbiente } : query,
    );
  }

  @Get('comprobantes/:claveAcceso')
  @AllowApiKey()
  @ApiOperation({
    summary: 'Obtener comprobante por clave de acceso',
    description: 'Obtiene detalle completo de un comprobante',
  })
  @ApiParam({
    name: 'claveAcceso',
    description: 'Clave de acceso de 49 dígitos',
  })
  @ApiResponse({ status: 200, description: 'Detalle del comprobante' })
  @ApiResponse({ status: 404, description: 'Comprobante no encontrado' })
  async obtenerComprobante(
    @Param('claveAcceso') claveAcceso: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<ComprobanteDetalladoDto> {
    this.logger.log(`GET /sri/comprobantes/${claveAcceso}`);
    await this.validateClaveAccesoAccess(claveAcceso, user);
    const result = await this.sriService.obtenerComprobante(claveAcceso);
    if (!result) {
      throw new NotFoundException(`Comprobante ${claveAcceso} no encontrado`);
    }
    // El DTO declara texto donde llegan fechas y columnas opcionales; el JSON
    // de la respuesta no cambia
    return result as unknown as ComprobanteDetalladoDto;
  }

  @Get('comprobantes/:claveAcceso/xml')
  @AllowApiKey()
  @ApiOperation({
    summary: 'Descargar XML autorizado',
    description: 'Descarga el XML autorizado del comprobante',
  })
  @ApiParam({
    name: 'claveAcceso',
    description: 'Clave de acceso de 49 dígitos',
  })
  @ApiResponse({ status: 200, description: 'XML autorizado' })
  @ApiResponse({ status: 404, description: 'XML no disponible' })
  async descargarXml(
    @Param('claveAcceso') claveAcceso: string,
    @Res() res: Response,
    @CurrentUser() user: JwtPayload,
  ): Promise<void> {
    this.logger.log(`GET /sri/comprobantes/${claveAcceso}/xml`);
    await this.validateClaveAccesoAccess(claveAcceso, user);
    const xml = await this.sriService.obtenerXmlAutorizado(claveAcceso);
    if (!xml) {
      throw new NotFoundException(`XML para ${claveAcceso} no disponible`);
    }
    res.setHeader('Content-Type', 'application/xml');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${claveAcceso}.xml"`,
    );
    res.send(xml);
  }

  @Get('comprobantes/:claveAcceso/ride')
  @AllowApiKey()
  @ApiOperation({
    summary: 'Descargar RIDE (PDF) del comprobante',
    description:
      'Genera y descarga el RIDE (Representaciin Impresa del Documento Electrnico) en PDF',
  })
  @ApiParam({
    name: 'claveAcceso',
    description: 'Clave de acceso de 49 digitos',
  })
  @ApiResponse({ status: 200, description: 'RIDE en PDF' })
  @ApiResponse({ status: 404, description: 'Comprobante no encontrado' })
  async descargarRide(
    @Param('claveAcceso') claveAcceso: string,
    @Res() res: Response,
    @CurrentUser() user: JwtPayload,
  ): Promise<void> {
    this.logger.log(`GET /sri/comprobantes/${claveAcceso}/ride`);
    await this.validateClaveAccesoAccess(claveAcceso, user);
    const pdfBuffer = await this.rideService.generarRide(claveAcceso);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="RIDE_${claveAcceso}.pdf"`,
    );
    res.send(pdfBuffer);
  }

  @Patch('comprobantes/:claveAcceso/anular')
  @AllowApiKey()
  @ApiOperation({
    summary: 'Anular comprobante',
    description:
      'Marca un comprobante como anulado. Solo aplica para comprobantes que NO han sido autorizados por el SRI',
  })
  @ApiParam({
    name: 'claveAcceso',
    description: 'Clave de acceso de 49 dígitos',
  })
  @ApiResponse({ status: 200, description: 'Comprobante anulado exitosamente' })
  @ApiResponse({
    status: 400,
    description: 'No se puede anular un comprobante autorizado',
  })
  @ApiResponse({ status: 404, description: 'Comprobante no encontrado' })
  async anularComprobante(
    @Param('claveAcceso') claveAcceso: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<{ message: string; claveAcceso: string; estadoAnterior: string }> {
    this.logger.log(`PATCH /sri/comprobantes/${claveAcceso}/anular`);
    await this.validateAnulacionAccess(claveAcceso, user);
    return this.sriService.anularComprobante(claveAcceso);
  }

  @Post('comprobantes/:claveAcceso/reintentar')
  @AllowApiKey()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reintentar comprobante fallido',
    description:
      'Reenvía al SRI un comprobante con estado DEVUELTA o RECHAZADO para intentar su autorización nuevamente',
  })
  @ApiParam({
    name: 'claveAcceso',
    description: 'Clave de acceso de 49 dígitos',
  })
  @ApiResponse({ status: 200, description: 'Comprobante reenviado' })
  @ApiResponse({
    status: 400,
    description:
      'El comprobante no puede ser reenviado, o tiene una solicitud de anulación pendiente',
  })
  @ApiResponse({ status: 404, description: 'Comprobante no encontrado' })
  async reintentarComprobante(
    @Param('claveAcceso') claveAcceso: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<{
    claveAcceso: string;
    estado: string;
    fechaAutorizacion?: string;
    mensaje: string;
    errores?: string[];
  }> {
    this.logger.log(`POST /sri/comprobantes/${claveAcceso}/reintentar`);
    await this.validateClaveAccesoAccess(claveAcceso, user);
    return this.sriService.reintentarComprobante(claveAcceso);
  }

  @Post('comprobantes/:claveAcceso/sincronizar')
  @AllowApiKey()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Actualizar un comprobante pendiente',
    description:
      'Consulta la autorización en el SRI y guarda el resultado, sin reenviar el XML. Si el SRI no tiene el comprobante, no cambia nada. Uno AUTORIZADO se devuelve sin consultar',
  })
  @ApiParam({
    name: 'claveAcceso',
    description: 'Clave de acceso de 49 dígitos',
  })
  @ApiResponse({ status: 200, type: SincronizarComprobanteResponseDto })
  @ApiResponse({ status: 404, description: 'Comprobante no encontrado' })
  @ApiResponse({ status: 500, description: 'No se pudo consultar al SRI' })
  async sincronizarComprobante(
    @Param('claveAcceso') claveAcceso: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<SincronizarComprobanteResponseDto> {
    this.logger.log(`POST /sri/comprobantes/${claveAcceso}/sincronizar`);
    await this.validateClaveAccesoAccess(claveAcceso, user);
    return this.sriService.sincronizarComprobante(claveAcceso);
  }

  @Get('verificar/:claveAcceso')
  @AllowApiKey()
  @ApiOperation({
    summary: 'Verificar estado en SRI',
    description:
      'Consulta directamente al SRI el estado de autorización de un comprobante. NO modifica la BD local.',
  })
  @ApiParam({
    name: 'claveAcceso',
    description: 'Clave de acceso de 49 dígitos',
  })
  @ApiResponse({ status: 200, description: 'Estado del comprobante en el SRI' })
  @ApiResponse({
    status: 404,
    description: 'Comprobante no encontrado en el SRI',
  })
  async verificarEnSri(
    @Param('claveAcceso') claveAcceso: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<{
    claveAcceso: string;
    existeEnSri: boolean;
    estado: string;
    fechaAutorizacion?: string;
    numeroAutorizacion?: string;
    mensajes?: string[];
    estadoLocal?: string;
    sincronizado: boolean;
  }> {
    this.logger.log(`GET /sri/verificar/${claveAcceso}`);
    await this.validateClaveAccesoAccess(claveAcceso, user);
    return this.sriService.verificarEnSri(claveAcceso);
  }

  @Post('sincronizar')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sincronizar comprobantes con SRI',
    description:
      'Consulta el SRI para comprobantes pendientes y actualiza el estado local. ' +
      'Flujo inteligente: primero consulta, si ya está autorizado actualiza BD, si no existe puede reintentar.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        estados: {
          type: 'array',
          items: { type: 'string' },
          description: 'Estados a sincronizar',
          example: ['PENDIENTE', 'EN PROCESO', 'DEVUELTA'],
        },
        reintentar: {
          type: 'boolean',
          description: 'Si true, reenvía los que no existen en SRI',
          default: false,
        },
        limite: {
          type: 'number',
          description: 'Máximo de comprobantes a procesar',
          default: 50,
        },
        rucEmisor: {
          type: 'string',
          description:
            'RUC del emisor a sincronizar (obligatorio para usuarios no-SUPERADMIN)',
          example: '0924383631001',
        },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Resultado de sincronización' })
  async sincronizar(
    @Body()
    body: {
      estados?: string[];
      reintentar?: boolean;
      limite?: number;
      rucEmisor?: string;
    },
    @CurrentUser() user: JwtPayload,
  ): Promise<{
    procesados: number;
    actualizados: number;
    reintentados: number;
    errores: number;
    detalle: Array<{
      claveAcceso: string;
      estadoAnterior: string;
      estadoSri: string;
      accion: string;
    }>;
  }> {
    this.logger.log(`POST /sri/sincronizar`);
    if (user.rol !== UserRole.SUPERADMIN) {
      if (!body.rucEmisor) {
        throw new ForbiddenException(
          'Debe especificar rucEmisor para sincronizar',
        );
      }
      const emisor = await this.emisoresService.validateRucAccess(
        body.rucEmisor,
        user,
      );
      // Por id del emisor ya validado, no por el RUC del cuerpo
      return this.sriService.sincronizarConSri({
        ...body,
        emisorIds: [emisor.id],
      });
    }
    // El cuerpo no se valida: `emisorIds` es interno y no puede venir de afuera
    return this.sriService.sincronizarConSri({ ...body, emisorIds: undefined });
  }

  // ==========================================
  // ANULACIÓN CON ACEPTACIÓN DEL RECEPTOR (#5)
  // ==========================================

  @Post('comprobantes/:claveAcceso/solicitud-anulacion')
  @AllowApiKey()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Crear solicitud de anulación con aceptación del receptor',
    description:
      'Crea una solicitud de anulación para retenciones, NC o ND. El receptor tiene 5 días hábiles para responder.',
  })
  @ApiParam({
    name: 'claveAcceso',
    description: 'Clave de acceso de 49 dígitos',
  })
  @ApiResponse({ status: 201, description: 'Solicitud creada' })
  @ApiResponse({
    status: 400,
    description: 'El comprobante no requiere aceptación o no se puede anular',
  })
  async crearSolicitudAnulacion(
    @Param('claveAcceso') claveAcceso: string,
    @Body() body: { motivo?: string },
    @CurrentUser() user: JwtPayload,
  ): Promise<{
    id: string;
    claveAcceso: string;
    estado: string;
    mensaje: string;
  }> {
    this.logger.log(
      `POST /sri/comprobantes/${claveAcceso}/solicitud-anulacion`,
    );
    await this.validateAnulacionAccess(claveAcceso, user);
    return this.sriService.crearSolicitudAnulacion(claveAcceso, body.motivo);
  }

  @Post('anulaciones/:solicitudId/responder')
  @AllowApiKey()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Responder solicitud de anulación (aceptar/rechazar)',
    description:
      'Registra la aceptación o el rechazo del receptor. Solo el tenant emisor y SUPERADMIN.',
  })
  @ApiParam({
    name: 'solicitudId',
    description: 'ID de la solicitud de anulación',
  })
  @ApiResponse({ status: 200, description: 'Respuesta registrada' })
  @ApiResponse({
    status: 400,
    description: 'La solicitud ya fue respondida o expiró',
  })
  async responderSolicitudAnulacion(
    @Param('solicitudId', ParseUUIDPipe) solicitudId: string,
    @Body() dto: RespuestaAnulacionDto,
    @CurrentUser() user: JwtPayload,
  ): Promise<{
    solicitudId: string;
    claveAcceso: string;
    estado: string;
    mensaje: string;
  }> {
    this.logger.log(`POST /sri/anulaciones/${solicitudId}/responder`);
    await this.findSolicitudAnulacion(solicitudId, user);
    return this.sriService.responderSolicitudAnulacion(
      solicitudId,
      dto.respuesta,
      dto.motivo,
    );
  }

  @Get('anulaciones/:solicitudId')
  @AllowApiKey()
  @ApiOperation({
    summary: 'Consultar estado de solicitud de anulación',
    description: 'Consulta el estado de una solicitud de anulación.',
  })
  @ApiParam({
    name: 'solicitudId',
    description: 'ID de la solicitud de anulación',
  })
  @ApiResponse({ status: 200, description: 'Estado de la solicitud' })
  @ApiResponse({ status: 404, description: 'Solicitud no encontrada' })
  async consultarSolicitudAnulacion(
    @Param('solicitudId', ParseUUIDPipe) solicitudId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<{
    id: string;
    comprobanteClaveAcceso: string;
    tipoComprobante: string;
    emisorRuc: string;
    receptorIdentificacion: string;
    estado: string;
    motivoSolicitud: string | null;
    respuestaMotivo: string | null;
    respondidoAt: Date | null;
    creadoAt: Date | null;
  }> {
    this.logger.log(`GET /sri/anulaciones/${solicitudId}`);
    return this.findSolicitudAnulacion(solicitudId, user);
  }

  // ==========================================
  // ANULACIÓN MASIVA (#8)
  // ==========================================

  @Post('comprobantes/anulacion-masiva')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Anulación masiva de comprobantes',
    description:
      'Anula múltiples comprobantes (más de 1000) en el mismo mes. Requiere rol SUPERADMIN.',
  })
  @ApiResponse({ status: 200, description: 'Anulación masiva completada' })
  @ApiResponse({ status: 403, description: 'Requiere rol SUPERADMIN' })
  async anularMasivamente(
    @Body() body: { clavesAcceso: string[] },
    @CurrentUser() user: JwtPayload,
  ): Promise<{
    procesados: number;
    anulados: number;
    errores: number;
    detalle: Array<{ claveAcceso: string; estado: string; error?: string }>;
  }> {
    this.logger.log(
      `POST /sri/comprobantes/anulacion-masiva - ${body.clavesAcceso.length} comprobantes`,
    );
    if (user.rol !== UserRole.SUPERADMIN) {
      throw new ForbiddenException(
        'La anulación masiva requiere rol SUPERADMIN',
      );
    }
    return this.sriService.anularMasivamente(body.clavesAcceso);
  }
}
