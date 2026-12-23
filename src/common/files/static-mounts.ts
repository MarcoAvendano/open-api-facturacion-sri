import { join } from 'path';

/**
 * Carpetas que ServeStaticModule publica sin autenticación. Solo las imágenes,
 * que Carbone lee para incrustarlas; el resto de PDFS_DIR tiene dueño y se
 * abre con enlaces firmados (`PrivateFilesController`).
 */
export function staticMounts(pdfDir: string) {
  return [{ rootPath: join(pdfDir, 'images'), serveRoot: '/images' }];
}
