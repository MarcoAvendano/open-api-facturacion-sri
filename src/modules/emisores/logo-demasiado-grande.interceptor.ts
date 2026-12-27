import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  PayloadTooLargeException,
} from '@nestjs/common';
import { catchError, throwError, type Observable } from 'rxjs';

/**
 * Multer corta el archivo grande y Nest lo convierte en 413: aquí pasa a ser el
 * 400 del contrato. Debe ir antes de FileInterceptor.
 */
@Injectable()
export class LogoDemasiadoGrandeInterceptor implements NestInterceptor {
  intercept(_: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next
      .handle()
      .pipe(
        catchError((error: unknown) =>
          throwError(() =>
            error instanceof PayloadTooLargeException
              ? new BadRequestException('El logo no puede superar 1 MB')
              : error,
          ),
        ),
      );
  }
}
