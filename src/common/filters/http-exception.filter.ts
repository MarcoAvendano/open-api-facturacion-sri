import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ConflictoConDatos } from './conflicto-con-datos';

/** El token de SSE y la firma de los enlaces dan acceso a quien los lea. */
const redact = (text: string) =>
  text.replace(/([?&](?:token|signature)=)[^&\s]*/g, '$1***');

/**
 * Los errores de pg y del sistema traen `code`; su mensaje revela tablas,
 * direcciones o rutas del servidor. Los de la aplicación no lo traen.
 */
const isInfrastructureError = (error: Error) => 'code' in error;

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Error interno del servidor';
    let detail: string | undefined;
    let stack: string | undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();
      message =
        typeof exceptionResponse === 'string'
          ? exceptionResponse
          : (exceptionResponse as any).message || exception.message;
    } else if (exception instanceof Error) {
      if (!isInfrastructureError(exception)) message = exception.message;
      detail = exception.message;
      stack = exception.stack;
    }

    this.logger.error(
      redact(
        `${request.method} ${request.url} - ${status} - ${detail ?? message}`,
      ),
      stack && redact(stack),
    );

    response.status(status).json({
      success: false,
      error: message,
      ...(exception instanceof ConflictoConDatos
        ? exception.datosPublicos()
        : {}),
      ...(process.env.NODE_ENV === 'development' && stack ? { stack } : {}),
    });
  }
}
