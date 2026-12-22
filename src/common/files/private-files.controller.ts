import {
  Controller,
  ForbiddenException,
  Get,
  Logger,
  NotFoundException,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { join } from 'path';
import { Public } from '../../modules/auth/decorators/public.decorator';
import { STORAGE_PATHS } from '../utils/storage-paths';
import { FileUrlService } from './file-url.service';
import { isPrivateFile } from './private-files';

/** Error de `res.sendFile`: rango o precondición que no se cumple, etc. */
interface SendFileError extends Error {
  status?: number;
  code?: string;
  headers?: Record<string, string>;
}

@ApiTags('Generate PDF')
@Controller('pdfs')
export class PrivateFilesController {
  private readonly logger = new Logger(PrivateFilesController.name);

  constructor(private readonly fileUrls: FileUrlService) {}

  /**
   * GET /pdfs/:type/:fileName
   * La firma de la query reemplaza al token. Sin límite de peticiones, como
   * cuando eran archivos estáticos (los visores piden por rangos).
   */
  @Get(':type/:fileName')
  @Public()
  @SkipThrottle()
  @ApiOperation({ summary: 'Abrir un archivo con su enlace firmado' })
  download(
    @Param('type') type: string,
    @Param('fileName') fileName: string,
    @Query() query: Record<string, unknown>,
    @Res() res: Response,
  ) {
    if (!this.fileUrls.verify(type, fileName, query.expires, query.signature)) {
      throw new ForbiddenException('Enlace inválido o vencido');
    }

    if (!isPrivateFile(type, fileName)) {
      throw new NotFoundException('Archivo no encontrado');
    }

    res.sendFile(
      fileName,
      { root: join(STORAGE_PATHS.pdfs, type) },
      (error?: SendFileError) => {
        if (!error || res.headersSent) return;

        const status = error.status ?? 500;
        if (status >= 500) {
          this.logger.error(
            `No se pudo enviar ${type}/${fileName}: ${error.code ?? error.message}`,
          );
        }
        // Describen el archivo que no se envió: el cliente lo esperaría
        for (const header of res.getHeaderNames()) {
          if (/^(content-|etag$|last-modified$|cache-control$)/.test(header)) {
            res.removeHeader(header);
          }
        }
        res
          .status(status)
          .set(error.headers ?? {})
          .end();
      },
    );
  }
}
