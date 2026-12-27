import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ALLOW_API_KEY } from './decorators/allow-api-key.decorator';

const MODULES = join(__dirname, '../..');

/** Archivos con @Controller, descubiertos para no olvidar uno nuevo. */
const archivos = readdirSync(MODULES, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
  .map((f) => join(MODULES, f))
  .filter((f) => /^@Controller\(/m.test(readFileSync(f, 'utf8')));

function rutasConApiKey(clase: new () => unknown): string[] {
  const base = Reflect.getMetadata(PATH_METADATA, clase) as string;
  const proto = clase.prototype as Record<string, object>;
  return Object.getOwnPropertyNames(proto).flatMap((nombre) => {
    // Por descriptor, para no ejecutar getters del prototipo
    const handler = Object.getOwnPropertyDescriptor(proto, nombre)
      ?.value as unknown;
    if (typeof handler !== 'function') return [];
    const metodo = Reflect.getMetadata(METHOD_METADATA, handler) as
      | RequestMethod
      | undefined;
    const permitida = (Reflect.getMetadata(ALLOW_API_KEY, handler) ??
      Reflect.getMetadata(ALLOW_API_KEY, clase)) as boolean | undefined;
    if (metodo === undefined || !permitida) return [];
    const paths = [
      Reflect.getMetadata(PATH_METADATA, handler) as string | string[],
    ].flat();
    return paths.map(
      (path: string) =>
        `${RequestMethod[metodo]} ${join('/', base, path).replace(/\/$/, '')}`,
    );
  });
}

describe('Rutas que admiten API key', () => {
  // Algunos controllers leen sus directorios al importarse
  const dir = mkdtempSync(join(tmpdir(), 'allowlist-'));
  const env = { ...process.env };

  beforeAll(() => {
    for (const nombre of ['TEMPLATES_DIR', 'PDFS_DIR', 'CERTS_DIR']) {
      process.env[nombre] = join(dir, nombre);
    }
  });

  afterAll(() => {
    process.env = env;
    rmSync(dir, { recursive: true, force: true });
  });

  it('son exactamente las de facturación', () => {
    const clases = archivos.flatMap((archivo) =>
      Object.values(
        jest.requireActual<Record<string, unknown>>(archivo),
      ).filter(
        (e): e is new () => unknown =>
          typeof e === 'function' &&
          Reflect.getMetadata(PATH_METADATA, e) !== undefined,
      ),
    );
    expect(clases.length).toBeGreaterThanOrEqual(archivos.length);

    expect(clases.flatMap(rutasConApiKey).sort()).toEqual(
      [
        'POST /sri/emitir/factura',
        'POST /sri/emitir/nota-credito',
        'POST /sri/emitir/nota-debito',
        'POST /sri/emitir/retencion',
        'POST /sri/emitir/guia-remision',
        'POST /sri/preview/factura',
        'POST /sri/validar',
        'GET /sri/comprobantes',
        'GET /sri/comprobantes/:claveAcceso',
        'GET /sri/comprobantes/:claveAcceso/xml',
        'GET /sri/comprobantes/:claveAcceso/ride',
        'GET /sri/autorizar/:claveAcceso',
        'GET /sri/verificar/:claveAcceso',
        'POST /sri/comprobantes/:claveAcceso/reintentar',
        'POST /sri/comprobantes/:claveAcceso/sincronizar',
        'PATCH /sri/comprobantes/:claveAcceso/anular',
        'POST /sri/comprobantes/:claveAcceso/solicitud-anulacion',
        'POST /sri/anulaciones/:solicitudId/responder',
        'GET /sri/anulaciones/:solicitudId',
        'GET /catalogos/impuestos',
        'GET /catalogos/retenciones',
        'GET /catalogos/formas-pago',
        'GET /catalogos/tipos-identificacion',
        'GET /catalogos/documentos-sustento',
        'GET /catalogos/motivos-traslado',
        'GET /emisores',
        'GET /emisores/:id',
      ].sort(),
    );
  });
});
