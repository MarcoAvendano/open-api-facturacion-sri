import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Query,
  Body,
  UseInterceptors,
  UploadedFile,
  HttpException,
  InternalServerErrorException,
  BadRequestException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { rmSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
  ApiConsumes,
  ApiBody,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { CertificateService } from './certificate.service';
import {
  UploadCertificateDto,
  ValidateCertificateDto,
} from './dto/certificate.dto';
import {
  STORAGE_PATHS,
  generateCertificateFilename,
} from '../../common/utils/storage-paths';
import {
  EmisoresRepository,
  type AlcanceEmisores,
} from '../emisores/emisores.repository';
import type { EmisorResponseDto } from '../emisores/dto';
import { EncryptionService } from '../../common/services/encryption.service';
import { XmlSignerService } from '../sri/services/xml-signer.service';
import { EmisoresService } from '../emisores/emisores.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtPayload, UserRole } from '../auth/dto/auth.dto';
import { Roles } from '../auth/decorators/roles.decorator';

@ApiTags('Certificates')
@ApiBearerAuth('JWT')
@Controller('certificates')
export class CertificateController {
  private readonly logger = new Logger(CertificateController.name);

  constructor(
    private readonly certificateService: CertificateService,
    private readonly emisoresRepository: EmisoresRepository,
    private readonly encryptionService: EncryptionService,
    private readonly xmlSignerService: XmlSignerService,
    private readonly emisoresService: EmisoresService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  private alcance(user: JwtPayload): AlcanceEmisores {
    return user.rol === UserRole.SUPERADMIN
      ? 'todos'
      : { tenantId: user.tenantId };
  }

  /**
   * Para quien no es SUPERADMIN, un archivo existe solo si un emisor de su
   * tenant lo tiene como certificado. Sin tenant no posee ninguno.
   */
  private async assertOwnership(
    fileName: string,
    user: JwtPayload,
  ): Promise<void> {
    const noExiste = new NotFoundException(
      `El certificado ${fileName} no existe`,
    );
    // Una ruta como `./x` apunta al mismo archivo, pero ningún emisor la usa
    if (basename(fileName) !== fileName) throw noExiste;

    const alcance = this.alcance(user);
    if (alcance === 'todos') return;

    const propio =
      alcance.tenantId &&
      (await this.emisoresRepository.isCertificadoReferenciado(
        fileName,
        alcance,
      ));
    if (!propio) throw noExiste;
  }

  /**
   * GET /certificates/list-certs
   * List available certificates
   */
  @Get('list-certs')
  @ApiOperation({ summary: 'Listar certificados disponibles' })
  @ApiQuery({ name: 'page', required: false, description: 'Número de página' })
  @ApiQuery({
    name: 'limit',
    required: false,
    description: 'Elementos por página',
  })
  @ApiResponse({ status: 200, description: 'Lista de certificados' })
  async listCertificates(
    @CurrentUser() user: JwtPayload,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const options: { page?: number; limit?: number } = {};
    if (page) options.page = parseInt(page);
    if (limit) options.limit = parseInt(limit);

    const alcance = this.alcance(user);
    let propios: Set<string> | undefined;
    if (alcance !== 'todos') {
      propios = new Set(
        alcance.tenantId
          ? await this.emisoresRepository.findCertificadoNombresByTenant(
              alcance.tenantId,
            )
          : [],
      );
    }

    const result = this.certificateService.listCertificates(options, propios);

    // Enriquecer con info de emisor vinculado desde la BD
    const certsWithEmisor = await Promise.all(
      result.certificates.map(async (cert) => {
        const emisor = await this.emisoresRepository.findResumenByCertificado(
          cert.name,
          alcance,
        );
        return {
          ...cert,
          emisorRuc: emisor?.ruc || null,
          emisorRazonSocial: emisor?.razon_social || null,
          validoHasta: emisor?.certificado_valido_hasta || null,
          sujeto: emisor?.certificado_sujeto || null,
        };
      }),
    );

    return {
      success: true,
      data: {
        certificates: certsWithEmisor,
        total: result.total,
        pagination: result.pagination,
      },
    };
  }

  /**
   * DELETE /certificates/delete-cert/:fileName
   * Delete a certificate
   */
  @Delete('delete-cert/:fileName')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Eliminar un certificado' })
  @ApiParam({ name: 'fileName', description: 'Nombre del archivo .p12' })
  @ApiResponse({ status: 200, description: 'Certificado eliminado' })
  @ApiResponse({ status: 404, description: 'Certificado no encontrado' })
  async deleteCertificate(
    @Param('fileName') fileName: string,
    @CurrentUser() user: JwtPayload,
  ) {
    if (!fileName || !fileName.toLowerCase().endsWith('.p12')) {
      throw new BadRequestException(
        'Nombre de archivo inválido. Debe tener extensión .p12',
      );
    }

    if (!this.certificateService.certificateExists(fileName)) {
      throw new NotFoundException(`El certificado ${fileName} no existe`);
    }

    await this.assertOwnership(fileName, user);

    // Limpiar datos del certificado en los emisores del usuario
    const cleared = await this.emisoresRepository.clearCertificadoByNombre(
      fileName,
      this.alcance(user),
    );
    const limpiados = cleared.map(({ id, ruc }) => ({ id, ruc }));

    // Eliminar archivo físico solo si ningún emisor lo usa
    await this.removeUnreferenced([fileName]);

    const tenants = new Set(cleared.map((emisor) => emisor.tenant_id));

    const emisoresLimpiados = limpiados.length;
    this.logger.log(
      `Certificado ${fileName} eliminado. Emisores actualizados: ${emisoresLimpiados}`,
    );

    this.eventEmitter.emit('certificado.eliminado', {
      fileName,
      emisoresActualizados: emisoresLimpiados,
      tenantId: tenants.size === 1 ? [...tenants][0] : null,
    });

    return {
      success: true,
      data: {
        message: `Certificado ${fileName} eliminado correctamente`,
        emisoresActualizados: emisoresLimpiados,
        emisores: limpiados,
      },
    };
  }

  /**
   * POST /certificates/upload-cert
   * Upload a P12 certificate with validation
   */
  @Post('upload-cert')
  @Roles(UserRole.ADMIN, UserRole.SUPERADMIN)
  @ApiOperation({ summary: 'Subir certificado P12 con validación' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        cert: { type: 'string', format: 'binary' },
        password: { type: 'string' },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Certificado subido y validado' })
  @ApiResponse({ status: 400, description: 'Certificado inválido' })
  @UseInterceptors(
    FileInterceptor('cert', {
      // En memoria: nada llega al disco hasta validar el acceso
      storage: memoryStorage(),
      fileFilter: (req, file, cb) => {
        if (file.originalname.toLowerCase().endsWith('.p12')) {
          cb(null, true);
        } else {
          cb(
            new BadRequestException('Solo se permiten archivos .p12') as any,
            false,
          );
        }
      },
      limits: {
        fileSize: 5 * 1024 * 1024, // 5MB
      },
    }),
  )
  async uploadCertificate(
    @UploadedFile() file: Express.Multer.File,
    @Body() body: UploadCertificateDto,
    @CurrentUser() user: JwtPayload,
  ) {
    if (!file) {
      throw new BadRequestException('No se proporcionó ningún archivo');
    }

    const { password, ruc } = body;

    if (!password) {
      throw new BadRequestException(
        'Se requiere la contraseña del certificado para validar su vigencia',
      );
    }

    if (!ruc) {
      throw new BadRequestException(
        'El RUC del emisor es obligatorio para vincular el certificado',
      );
    }

    // Validar acceso tenant antes de procesar
    const emisor = await this.emisoresService.validateRucAccess(ruc, user);

    const fileName = generateCertificateFilename(file.originalname);
    const filePath = join(STORAGE_PATHS.certs, fileName);
    this.storeFile(filePath, file.buffer);
    let vinculado = false;

    try {
      // Validate certificate expiry
      const validation = this.certificateService.validateCertificateExpiry(
        fileName,
        password,
      );

      if (!validation.isValid) {
        throw new BadRequestException({
          message: `Certificado no válido: ${validation.reason}`,
          validationDetails: {
            isExpired: validation.isExpired,
            isNotYetValid: validation.isNotYetValid,
            expiryDate: validation.expiryDate,
            startDate: validation.startDate,
          },
        });
      }

      const response: any = {
        success: true,
        data: {
          message: 'Certificado subido y validado correctamente',
          fileName,
          size: file.size,
          uploadedAt: new Date().toISOString(),
          validation: {
            isValid: validation.isValid,
            expiryDate: validation.expiryDate,
            daysUntilExpiry: validation.daysUntilExpiry,
            subject: validation.subject,
          },
        },
      };

      // Add warning if certificate expires soon
      if (validation.warning) {
        response.data.warning = validation.warning;
      }

      // Bind certificate to emisor (mandatory)
      const bindingResult = await this.bindCertificateToEmisor(
        emisor,
        user,
        fileName,
        password,
        validation.expiryDate,
        validation.subject?.commonName || '',
        file.buffer,
      );

      if (!bindingResult.success) {
        this.logger.warn(
          `No se pudo vincular certificado: ${bindingResult.message}`,
        );
        throw new InternalServerErrorException(
          'No se pudo vincular el certificado al emisor. Intente nuevamente.',
        );
      }

      vinculado = true;
      response.data.emisorBinding = {
        ruc: ruc,
        message: 'Certificado vinculado al emisor correctamente',
      };
      this.logger.log(
        `Certificado ${fileName} vinculado al emisor RUC: ${ruc}`,
      );
      this.eventEmitter.emit('certificado.subido', {
        fileName,
        size: file.size,
        subject: validation.subject?.commonName || '',
        tenantId: emisor.tenantId ?? null,
      });

      return response;
    } catch (error) {
      // Sin vincular nadie puede usar el archivo: no se conserva
      if (!vinculado) this.discardFile(filePath);

      if (error instanceof HttpException) {
        throw error;
      }

      throw new BadRequestException(
        `Error al validar el certificado: ${(error as Error).message}. Verifique la contraseña.`,
      );
    }
  }

  /**
   * Encrypt password using EncryptionService
   */
  private async encryptPassword(password: string): Promise<string> {
    return this.encryptionService.encrypt(password);
  }

  /**
   * Decrypt password using EncryptionService
   */
  async decryptPassword(encryptedPassword: string): Promise<string> {
    return this.encryptionService.decrypt(encryptedPassword);
  }

  /** `wx` falla antes que reemplazar un archivo existente. */
  private storeFile(filePath: string, content: Buffer): void {
    try {
      writeFileSync(filePath, content, { flag: 'wx' });
    } catch (error) {
      this.logger.error(
        `No se pudo guardar el certificado: ${(error as Error).message}`,
      );
      // Si ya existía, el archivo es de otro: no se toca
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        this.discardFile(filePath);
      }
      throw new InternalServerErrorException(
        'No se pudo guardar el certificado. Intente nuevamente.',
      );
    }
  }

  /** No lanza: el error que importa es el que motivó el descarte. */
  private discardFile(filePath: string): void {
    try {
      rmSync(filePath, { force: true });
    } catch (error) {
      this.logger.error(
        `No se pudo borrar el archivo subido: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Borra los archivos que ya nadie referencia, para no dejar claves privadas
   * huérfanas. Un fallo no deshace lo ya guardado en la base: solo se registra.
   */
  private async removeUnreferenced(fileNames: string[]): Promise<void> {
    for (const fileName of new Set(fileNames)) {
      try {
        const enUso = await this.emisoresRepository.isCertificadoReferenciado(
          fileName,
          'todos',
        );
        if (!enUso) this.certificateService.deleteCertificate(fileName);
      } catch (error) {
        this.logger.warn(
          `No se pudo borrar el archivo del certificado ${fileName}: ${(error as Error).message}`,
        );
      }
    }
  }

  /**
   * Bind certificate to emisor in database
   */
  private async bindCertificateToEmisor(
    emisor: EmisorResponseDto,
    user: JwtPayload,
    fileName: string,
    password: string,
    expiryDate: Date,
    subject: string,
    p12Buffer: Buffer,
  ): Promise<{ success: boolean; message: string }> {
    const { ruc } = emisor;

    try {
      // Encrypt password
      const encryptedPassword = await this.encryptPassword(password);

      // Update emisor with certificate info including the binary P12
      const certificado = {
        certificado_nombre: fileName,
        certificado_password_encrypted: encryptedPassword,
        certificado_valido_hasta: expiryDate,
        certificado_sujeto: subject,
        certificado_p12: p12Buffer,
      };
      // SUPERADMIN: el RUC identifica al titular, se vinculan todos sus emisores
      const reemplazados =
        user.rol === UserRole.SUPERADMIN
          ? await this.emisoresRepository.linkCertificadoByRuc(ruc, certificado)
          : await this.emisoresRepository.linkCertificado(
              emisor.id,
              certificado,
            );
      await this.removeUnreferenced(reemplazados);

      // FIX P4: Invalidar caché del certificado en XmlSignerService
      // para forzar la carga del nuevo P12 en la próxima firma
      this.xmlSignerService.clearEmisorCache(ruc);
      this.logger.log(`Caché de certificado invalidado para RUC: ${ruc}`);

      return { success: true, message: 'Certificado vinculado correctamente' };
    } catch (error) {
      this.logger.error(
        `Error al vincular certificado: ${(error as Error).message}`,
      );
      return { success: false, message: (error as Error).message };
    }
  }

  /**
   * GET /certificates/cert-info/:fileName
   * Get certificate info
   */
  @Get('cert-info/:fileName')
  @ApiOperation({ summary: 'Obtener información de un certificado' })
  @ApiParam({ name: 'fileName', description: 'Nombre del archivo .p12' })
  @ApiResponse({ status: 200, description: 'Información del certificado' })
  @ApiResponse({ status: 404, description: 'Certificado no encontrado' })
  async getCertificateInfo(
    @Param('fileName') fileName: string,
    @CurrentUser() user: JwtPayload,
  ) {
    if (!fileName || !fileName.toLowerCase().endsWith('.p12')) {
      throw new BadRequestException(
        'Nombre de archivo inválido. Debe tener extensión .p12',
      );
    }

    await this.assertOwnership(fileName, user);

    const certInfo = this.certificateService.getCertificateInfo(fileName);

    return {
      success: true,
      data: certInfo,
    };
  }

  /**
   * POST /certificates/validate-cert/:fileName
   * Validate an existing certificate with password
   */
  @Post('validate-cert/:fileName')
  @ApiOperation({ summary: 'Validar certificado existente' })
  @ApiParam({ name: 'fileName', description: 'Nombre del archivo .p12' })
  @ApiResponse({ status: 200, description: 'Resultado de validación' })
  @ApiResponse({ status: 404, description: 'Certificado no encontrado' })
  async validateCertificate(
    @Param('fileName') fileName: string,
    @Body() body: ValidateCertificateDto,
    @CurrentUser() user: JwtPayload,
  ) {
    if (!fileName || !fileName.toLowerCase().endsWith('.p12')) {
      throw new BadRequestException(
        'Nombre de archivo inválido. Debe tener extensión .p12',
      );
    }

    const { password } = body;

    if (!password) {
      throw new BadRequestException(
        'Se requiere la contraseña del certificado',
      );
    }

    await this.assertOwnership(fileName, user);

    let validation;
    try {
      validation = this.certificateService.validateCertificateExpiry(
        fileName,
        password,
      );
    } catch (error) {
      throw new BadRequestException(
        `No se pudo validar el certificado. Verifique la contraseña. ${error.message || ''}`,
      );
    }

    const response: any = {
      success: true,
      data: {
        fileName: fileName,
        validation: validation,
      },
    };

    // If certificate is not valid, change response status
    if (!validation.isValid) {
      response.success = false;
      response.error = validation.reason;
      throw new BadRequestException(response);
    }

    return response;
  }
}
