import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { rmSync } from 'fs';
import { catchError, Observable, throwError } from 'rxjs';

/**
 * Multer guarda el archivo antes de validar el body y de ejecutar el handler:
 * si cualquiera de los dos falla, se borra ese archivo (y solo ese) y el error
 * sigue su camino sin cambios. Debe declararse después de `FileInterceptor`.
 */
@Injectable()
export class RemoveUploadOnErrorInterceptor implements NestInterceptor {
  private readonly logger = new Logger(RemoveUploadOnErrorInterceptor.name);

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const { file } = context
      .switchToHttp()
      .getRequest<{ file?: Express.Multer.File }>();

    return next.handle().pipe(
      catchError((error: unknown) => {
        if (file) this.remove(file.path);
        return throwError(() => error);
      }),
    );
  }

  private remove(path: string): void {
    try {
      rmSync(path, { force: true });
    } catch (error) {
      this.logger.error(
        `No se pudo borrar el archivo subido: ${(error as Error).message}`,
      );
    }
  }
}
