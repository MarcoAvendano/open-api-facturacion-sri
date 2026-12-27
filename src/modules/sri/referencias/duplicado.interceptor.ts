import {
  CallHandler,
  ExecutionContext,
  HttpStatus,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Response } from 'express';
import { map, type Observable } from 'rxjs';

/** Un pedido repetido no crea nada: 200 en vez de 201. */
@Injectable()
export class DuplicadoInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      map((body: unknown) => {
        if ((body as { duplicado?: boolean } | null)?.duplicado) {
          context.switchToHttp().getResponse<Response>().status(HttpStatus.OK);
        }
        return body;
      }),
    );
  }
}
