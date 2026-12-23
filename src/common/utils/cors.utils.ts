import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';
import type { Request } from 'express';

type CorsDelegate = (
  req: Pick<Request, 'method' | 'path' | 'headers'>,
  callback: (error: Error | null, options: CorsOptions) => void,
) => void;

/**
 * En producción se exige la cabecera Origin, salvo en los enlaces firmados de
 * /pdfs (el navegador no la envía al abrirlos y la firma ya los autoriza) y en
 * las peticiones con API key, que vienen de servidores.
 */
export function createCorsDelegate(
  allowedOrigins: string[],
  isProduction: boolean,
): CorsDelegate {
  return (req, callback) => {
    const isSignedLink =
      ['GET', 'HEAD'].includes(req.method) && req.path.startsWith('/pdfs/');
    const hasApiKey = req.headers['x-api-key'] !== undefined;

    callback(null, {
      origin: (origin, done) => {
        if (!origin) {
          return isProduction && !isSignedLink && !hasApiKey
            ? done(new Error('CORS: Origin requerido en producción'))
            : done(null, true);
        }
        if (allowedOrigins.includes(origin)) return done(null, true);
        done(new Error('CORS: Origen no permitido'));
      },
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Tenant-ID',
        'X-Output-Format',
      ],
      credentials: true,
    });
  };
}
