import { INestApplication, Module, Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import {
  AbstractLoader,
  ExpressLoader,
  ServeStaticModule,
} from '@nestjs/serve-static';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { Test } from '@nestjs/testing';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  chmodSync,
  writeFileSync,
} from 'fs';
import { IncomingHttpHeaders, request as httpRequest, Server } from 'http';
import { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import configuration from '../../config/configuration';
import { AuthService } from '../../modules/auth/auth.service';
import { UserRole } from '../../modules/auth/dto/auth.dto';
import { JwtAuthGuard } from '../../modules/auth/guards/jwt-auth.guard';
import { JwtStrategy } from '../../modules/auth/strategies/jwt.strategy';
import { DocumentModule } from '../../modules/document/document.module';
import { DocumentService } from '../../modules/document/document.service';
import { PdfModule } from '../../modules/pdf/pdf.module';
import { PdfService } from '../../modules/pdf/pdf.service';
import { TemplateService } from '../../modules/template/template.service';
import { AllExceptionsFilter } from '../filters/http-exception.filter';
import { staticMounts } from './static-mounts';

const PUBLIC_URL = 'http://api.test';
const SECRET = 'test-jwt-value';
const TENANT_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const TENANT_B = 'bbbbbbbb-0000-4000-8000-000000000002';

const user = (n: number, rol: UserRole, tenantId: string | null) => ({
  sub: `00000000-0000-4000-8000-00000000000${n}`,
  email: `u${n}@test.local`,
  rol,
  tenantId,
});
const USERS = {
  a: user(1, UserRole.ADMIN, TENANT_A),
  b: user(2, UserRole.ADMIN, TENANT_B),
  c: user(3, UserRole.ADMIN, null),
  d: user(4, UserRole.ADMIN, null),
  root: user(5, UserRole.SUPERADMIN, null),
};
type Who = keyof typeof USERS;

interface Saved {
  fileName: string;
  fileUrl: string;
}

interface Listing {
  files: { name: string; fileUrl: string }[];
  total: number;
  pagination: unknown;
}

interface Data {
  content: string;
}

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
  json: unknown;
}

let dir: string;
let app: INestApplication;
let port: number;
let throttleLimit: number;

/** Petición cruda: la ruta llega al servidor sin normalizar. */
function send(
  method: string,
  path: string,
  options: {
    as?: Who;
    headers?: Record<string, string>;
    body?: Buffer;
  } = {},
): Promise<Reply> {
  const headers: Record<string, string | number> = { ...options.headers };
  if (options.as) {
    const token = new JwtService({ secret: SECRET }).sign(USERS[options.as]);
    headers.authorization = `Bearer ${token}`;
  }
  if (options.body) headers['content-length'] = options.body.length;

  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, method, path, headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString();
          let json: unknown;
          try {
            json = JSON.parse(body) as unknown;
          } catch {
            json = undefined;
          }
          resolve({
            status: res.statusCode!,
            headers: res.headers,
            body,
            json,
          });
        });
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}

/** Ruta y query de un fileUrl, sin tocar nada más. */
function pathOf(fileUrl: string): string {
  expect(fileUrl.startsWith(`${PUBLIC_URL}/pdfs/`)).toBe(true);
  return fileUrl.slice(PUBLIC_URL.length);
}

const open = (fileUrl: string) => send('GET', pathOf(fileUrl));

function postJson(path: string, as: Who, data: unknown) {
  return send('POST', path, {
    as,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(data)),
  });
}

async function save(
  as: Who,
  content = 'contenido',
  path = '/generate-pdf/save/t',
): Promise<Saved> {
  const reply = await postJson(path, as, { jsonData: { content } });
  expect(reply.status).toBe(201);
  return (reply.json as { data: Saved }).data;
}

async function upload(
  as: Who,
  originalName: string,
  content = 'subido',
  type = 'others',
): Promise<Saved> {
  const body = Buffer.from(
    '--x\r\n' +
      `Content-Disposition: form-data; name="pdf"; filename="${originalName}"\r\n` +
      'Content-Type: application/pdf\r\n\r\n' +
      `${content}\r\n--x--\r\n`,
  );
  const reply = await send('POST', `/generate-pdf/upload/${type}`, {
    as,
    headers: { 'content-type': 'multipart/form-data; boundary=x' },
    body,
  });
  expect(reply.status).toBe(201);
  return (reply.json as { data: Saved }).data;
}

async function list(as: Who, type = 'others', query = '') {
  const reply = await send('GET', `/generate-pdf/list/${type}${query}`, { as });
  expect(reply.status).toBe(200);
  return (reply.json as { data: Listing }).data;
}

const names = async (as: Who, type = 'others') =>
  (await list(as, type)).files.map((f) => f.name).sort();

const remove = (as: Who, type: string, fileName: string) =>
  send('DELETE', `/generate-pdf/${type}/${fileName}`, { as });

const notFound = (type: string, fileName: string) => ({
  success: false,
  error: `Archivo ${fileName} no encontrado en ${type}`,
});

const file = (type: string, name: string) => join(dir, type, name);

function setEnv() {
  Object.assign(process.env, {
    PORT: '3001',
    PUBLIC_URL,
    CARBONE_API: 'http://127.0.0.1:1',
    SRI_RECEPTION_WSDL: 'http://127.0.0.1:1/r',
    SRI_AUTHORIZATION_WSDL: 'http://127.0.0.1:1/a',
    JWT_SECRET: SECRET,
    ENCRYPTION_KEY: 'x',
    ENCRYPTION_SALT: 'x',
    TEMPLATES_DIR: join(dir, 'templates'),
    PDFS_DIR: dir,
    CERTS_DIR: join(dir, 'certs'),
    XMLS_DIR: join(dir, 'xmls'),
  });
}

async function startApp() {
  @Module({
    imports: [PassportModule],
    providers: [
      JwtStrategy,
      { provide: AuthService, useValue: { validatePayload: (p: object) => p } },
    ],
  })
  class TestAuthModule {}

  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        load: [configuration],
      }),
      EventEmitterModule.forRoot(),
      ThrottlerModule.forRoot([{ ttl: 60000, limit: throttleLimit }]),
      ServeStaticModule.forRoot(...staticMounts(dir)),
      TestAuthModule,
      PdfModule,
      DocumentModule,
    ],
    providers: [
      { provide: APP_GUARD, useClass: JwtAuthGuard },
      { provide: APP_GUARD, useClass: ThrottlerGuard },
    ],
  })
    // Al compilar aún no hay adaptador HTTP y no se montaría nada.
    .overrideProvider(AbstractLoader)
    .useClass(ExpressLoader)
    .overrideProvider(TemplateService)
    .useValue({ findTemplate: () => '/plantillas/t.docx' })
    .overrideProvider(PdfService)
    .useValue({
      generatePDF: (data: Data) => Promise.resolve(Buffer.from(data.content)),
      generatePDFWithImages: (data: Data) =>
        Promise.resolve(Buffer.from(data.content)),
    })
    .overrideProvider(DocumentService)
    .useValue({
      generateDocument: (data: Data) =>
        Promise.resolve(Buffer.from(data.content)),
      getMimeType: () => 'application/octet-stream',
    })
    .compile();

  app = moduleRef.createNestApplication({ logger: false });
  app.useGlobalFilters(new AllExceptionsFilter());
  await app.listen(0, '127.0.0.1');
  const server = app.getHttpServer() as Server;
  port = (server.address() as AddressInfo).port;
}

describe('archivos privados (HTTP)', () => {
  const env = { ...process.env };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'private-files-'));
    for (const sub of ['con_firma', 'others', 'documents', 'images']) {
      mkdirSync(join(dir, sub));
    }
    setEnv();
    delete process.env.PDF_URL_TTL_SECONDS;
    throttleLimit = 1000;
    await startApp();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    process.env = { ...env };
  });

  describe('dueño del archivo (S20)', () => {
    it.each([
      ['/generate-pdf/save/t', 'others'],
      ['/generate-pdf/with-images/save/t', 'others'],
      ['/documents/save/t?format=pdf', 'documents'],
    ])('%s solo lo ve su dueño y SUPERADMIN', async (path, type) => {
      const created: Partial<Record<Who, string>> = {};
      for (const who of ['a', 'b', 'c', 'd'] as const) {
        created[who] = (await save(who, who, path)).fileName;
      }

      for (const who of ['a', 'b', 'c', 'd'] as const) {
        expect(await names(who, type)).toEqual([created[who]]);
      }
      expect(await names('root', type)).toEqual(Object.values(created).sort());
    });

    it.each(['con_firma', 'others'])(
      'lo subido a %s solo lo ve su dueño y SUPERADMIN',
      async (type) => {
        const a = await upload('a', 'Mi Factura.pdf', 'a', type);
        const c = await upload('c', 'Mi Factura.pdf', 'c', type);

        expect(a.fileName).toMatch(/_Mi_Factura\.pdf$/);
        expect(await names('a', type)).toEqual([a.fileName]);
        expect(await names('b', type)).toEqual([]);
        expect(await names('c', type)).toEqual([c.fileName]);
        expect(await names('d', type)).toEqual([]);
        expect(await names('root', type)).toEqual(
          [a.fileName, c.fileName].sort(),
        );
      },
    );

    it('totales y paginación cuentan solo lo propio', async () => {
      for (let i = 0; i < 3; i++) await save('a');
      for (let i = 0; i < 2; i++) await save('b');

      const page = await list('a', 'others', '?page=2&limit=2');

      expect(page.total).toBe(3);
      expect(page.files).toHaveLength(1);
      expect(page.pagination).toEqual({
        page: 2,
        limit: 2,
        totalPages: 2,
        hasNextPage: false,
        hasPrevPage: true,
      });
      expect((await list('c')).total).toBe(0);
      expect((await list('root')).total).toBe(5);
    });

    it('borrar lo ajeno responde como inexistente y no borra', async () => {
      const a = await save('a');
      const c = await save('c');

      for (const [who, name] of [
        ['b', a.fileName],
        ['c', a.fileName],
        ['d', c.fileName],
        ['a', c.fileName],
        ['a', 'no_existe.pdf'],
      ] as [Who, string][]) {
        const reply = await remove(who, 'others', name);
        expect(reply.status).toBe(404);
        expect(reply.json).toEqual(notFound('others', name));
      }
      expect(existsSync(file('others', a.fileName))).toBe(true);
      expect(existsSync(file('others', c.fileName))).toBe(true);

      expect((await remove('a', 'others', a.fileName)).status).toBe(200);
      expect((await remove('root', 'others', c.fileName)).status).toBe(200);
      expect(readdirSync(join(dir, 'others'))).toEqual([]);
    });

    it('los archivos sin prefijo son solo de SUPERADMIN', async () => {
      const legacy = [
        'documento_1.pdf',
        `t_${TENANT_B}_1_x.pdf`,
        `${TENANT_B}.pdf`,
      ].sort();
      legacy.forEach((name) => writeFileSync(file('others', name), 'viejo'));

      for (const who of ['a', 'b', 'c'] as const) {
        expect((await list(who)).total).toBe(0);
        for (const name of legacy) {
          const reply = await remove(who, 'others', name);
          expect(reply.status).toBe(404);
          expect(reply.json).toEqual(notFound('others', name));
        }
      }
      expect(await names('root')).toEqual(legacy);
      for (const { fileUrl } of (await list('root')).files) {
        expect((await open(fileUrl)).body).toBe('viejo');
      }
      expect((await remove('root', 'others', legacy[0])).status).toBe(200);
    });

    it('un nombre subido que imita el prefijo ajeno no cambia el dueño', async () => {
      const b = await save('b');
      const prefix = b.fileName.slice(0, b.fileName.indexOf('_'));

      const forged = await upload('a', `${prefix}_factura.pdf`);

      expect(forged.fileName.startsWith(prefix)).toBe(false);
      expect(await names('b')).toEqual([b.fileName]);
      expect(await names('a')).toEqual([forged.fileName]);
    });

    it('dos subidas o generaciones iguales no se sobrescriben', async () => {
      jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);

      const created = [
        await upload('a', 'x.pdf', 'uno'),
        await upload('a', 'x.pdf', 'dos'),
        await upload('b', 'x.pdf', 'tres'),
        await save('a', 'cuatro'),
        await save('a', 'cinco'),
      ];

      expect(
        created.map((f) => readFileSync(file('others', f.fileName), 'utf8')),
      ).toEqual(['uno', 'dos', 'tres', 'cuatro', 'cinco']);
    });

    it('un nombre subido muy largo cabe en el filesystem', async () => {
      const { fileName } = await upload('a', `${'n'.repeat(240)}.pdf`);

      expect(fileName.length).toBeLessThanOrEqual(255);
      expect(fileName.endsWith('n.pdf')).toBe(true);
    });

    it('borrar no sale de la carpeta ni sigue enlaces', async () => {
      const a = await save('a');
      const b = await save('b', 'de b');
      const prefix = a.fileName.slice(0, a.fileName.indexOf('_'));
      writeFileSync(join(dir, 'fuera.pdf'), 'fuera');
      const link = `${prefix}_link.pdf`;
      symlinkSync(file('others', b.fileName), file('others', link));
      mkdirSync(file('others', `${prefix}_d`));

      for (const [who, name] of [
        ['a', `${prefix}_d%2F..%2F${b.fileName}`],
        ['a', `${prefix}_d%2F..%2F..%2Ffuera.pdf`],
        ['root', '..%2Ffuera.pdf'],
        ['a', link],
        ['root', link],
      ] as [Who, string][]) {
        expect((await remove(who, 'others', name)).status).toBe(404);
      }
      expect(existsSync(join(dir, 'fuera.pdf'))).toBe(true);
      expect(existsSync(file('others', b.fileName))).toBe(true);
      expect(existsSync(file('others', link))).toBe(true);
      expect(await names('a')).toEqual([a.fileName]);
      expect(await names('root')).toEqual([a.fileName, b.fileName].sort());
    });
  });

  describe('enlaces firmados (S21)', () => {
    it('el fileUrl de cada endpoint abre sin cabeceras', async () => {
      const urls: [string, string][] = [
        [(await save('a', 'uno')).fileUrl, 'uno'],
        [
          (await save('a', 'dos', '/generate-pdf/with-images/save/t')).fileUrl,
          'dos',
        ],
        [
          (await save('a', 'tres', '/documents/save/t?format=docx')).fileUrl,
          'tres',
        ],
        [(await upload('a', 'x.pdf', 'cuatro', 'con_firma')).fileUrl, 'cuatro'],
        [(await list('a', 'con_firma')).files[0].fileUrl, 'cuatro'],
      ];

      for (const [url, content] of urls) {
        const reply = await open(url);
        expect([reply.status, reply.body]).toEqual([200, content]);
      }
    });

    it('conserva las cabeceras, rangos y revalidación del servidor estático', async () => {
      const pdf = await save('a', '0123456789');
      const docx = await save('a', 'd', '/documents/save/t?format=docx');
      const path = pathOf(pdf.fileUrl);

      const full = await send('GET', path);
      expect(full.headers['content-type']).toBe('application/pdf');
      expect(full.headers['content-length']).toBe('10');
      expect(full.headers['accept-ranges']).toBe('bytes');
      expect(full.headers['cache-control']).toBe('public, max-age=0');
      expect(full.headers['last-modified']).toBeDefined();
      expect((await open(docx.fileUrl)).headers['content-type']).toBe(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );

      const part = await send('GET', path, { headers: { range: 'bytes=2-4' } });
      expect([part.status, part.body]).toEqual([206, '234']);
      expect(part.headers['content-range']).toBe('bytes 2-4/10');

      const out = await send('GET', path, { headers: { range: 'bytes=50-' } });
      expect(out.status).toBe(416);
      expect(out.headers['content-range']).toBe('bytes */10');

      const head = await send('HEAD', path);
      expect([head.status, head.body]).toEqual([200, '']);

      const cached = await send('GET', path, {
        headers: { 'if-none-match': full.headers.etag! },
      });
      expect(cached.status).toBe(304);
    });

    it('abrir enlaces no consume el límite de peticiones', async () => {
      await app.close();
      throttleLimit = 2;
      await startApp();
      const { fileUrl } = await save('a');

      for (let i = 0; i < 4; i++) {
        expect((await open(fileUrl)).status).toBe(200);
      }
    });

    it('sin firma, o con firma, nombre, tipo o caducidad alterados: 403', async () => {
      const a = await save('a');
      const b = await save('b');
      writeFileSync(file('con_firma', a.fileName), 'otro tipo');
      const url = new URL(a.fileUrl);
      const expires = url.searchParams.get('expires')!;
      const signature = url.searchParams.get('signature')!;
      const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
      const base = url.pathname;
      const query = (e: string, s: string) => `?expires=${e}&signature=${s}`;

      const paths = [
        base,
        `${base}?expires=${expires}`,
        `${base}?signature=${signature}`,
        base + query(expires, flipped),
        base + query(expires, signature.slice(0, -1)),
        base + query(expires, ''),
        base + query(String(Number(expires) + 1), signature),
        base + query(`0${expires}`, signature),
        base + query(`${expires}.0`, signature),
        base + query('abc', signature),
        `${base}${url.search}&expires=${expires}`,
        `${base}${url.search}&signature=${signature}`,
        `${base}?expires[]=${expires}&signature=${signature}`,
        base.replace('/others/', '/con_firma/') + url.search,
        base.replace('/others/', '/images/') + url.search,
        base.replace(a.fileName, b.fileName) + url.search,
      ];

      for (const path of paths) {
        const reply = await send('GET', path);
        expect([path, reply.status]).toEqual([path, 403]);
        expect(reply.json).toEqual({
          success: false,
          error: 'Enlace inválido o vencido',
        });
      }
    });

    it('un enlace firmado con otro secreto JWT no abre', async () => {
      const { fileUrl } = await save('a');
      await app.close();
      process.env.JWT_SECRET = 'otro';
      await startApp();

      expect((await open(fileUrl)).status).toBe(403);
    });

    it('dura 86400 segundos y luego responde 403', async () => {
      const now = 1_800_000_000_000;
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      const { fileUrl } = await save('a');

      expect(new URL(fileUrl).searchParams.get('expires')).toBe(
        String(now / 1000 + 86400),
      );
      clock.mockReturnValue(now + 86_399_000);
      expect((await open(fileUrl)).status).toBe(200);
      clock.mockReturnValue(now + 86_400_000);
      expect((await open(fileUrl)).status).toBe(403);
    });

    it('PDF_URL_TTL_SECONDS cambia la duración', async () => {
      await app.close();
      process.env.PDF_URL_TTL_SECONDS = '60';
      await startApp();
      jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);

      const { fileUrl } = await save('a');

      expect(new URL(fileUrl).searchParams.get('expires')).toBe('1800000060');
    });

    it.each(['0', '-1', '1.5', 'abc', '10s', ' ', '1e3', '9'.repeat(20)])(
      'rechaza PDF_URL_TTL_SECONDS=%j',
      (value) => {
        process.env.PDF_URL_TTL_SECONDS = value;

        expect(() => configuration()).toThrow('PDF_URL_TTL_SECONDS');
      },
    );

    it('archivo inexistente: 404 con firma válida, 403 sin ella', async () => {
      const { fileName, fileUrl } = await save('a');
      unlinkSync(file('others', fileName));

      expect((await open(fileUrl)).status).toBe(404);
      expect((await send('GET', `/pdfs/others/${fileName}`)).status).toBe(403);
    });

    // root lee archivos sin permisos, así que no puede provocar el fallo
    const itSinRoot = process.getuid?.() === 0 ? it.skip : it;
    itSinRoot(
      'un fallo de lectura responde 500 y queda registrado sin la firma',
      async () => {
        const { fileUrl, fileName } = await save('a');
        const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
        chmodSync(file('others', fileName), 0o000);
        const reply = await open(fileUrl);
        const missing = await open(`${fileUrl}x`);

        expect([reply.status, reply.body]).toEqual([500, '']);
        expect(missing.status).toBe(403);
        const messages = log.mock.calls.map(([message]) => String(message));
        expect(messages[0]).toBe(
          `No se pudo enviar others/${fileName}: EACCES`,
        );
        expect(messages.join()).not.toContain(
          new URL(fileUrl).searchParams.get('signature'),
        );
        log.mockRestore();
      },
    );

    it('un enlace cuyo archivo pasó a ser symlink o carpeta no abre', async () => {
      const link = await save('a');
      const folder = await save('a');
      writeFileSync(join(dir, 'secreto.pdf'), 'secreto');
      unlinkSync(file('others', link.fileName));
      symlinkSync(join(dir, 'secreto.pdf'), file('others', link.fileName));
      unlinkSync(file('others', folder.fileName));
      mkdirSync(file('others', folder.fileName));

      for (const url of [link.fileUrl, folder.fileUrl]) {
        expect((await open(url)).status).toBe(404);
      }
    });

    it('las variantes de traversal no dan acceso', async () => {
      const { fileName, fileUrl } = await save('a');
      const { search } = new URL(fileUrl);
      writeFileSync(join(dir, 'secreto.pdf'), 'secreto');

      for (const path of [
        '/pdfs/others/..%2Fsecreto.pdf',
        '/pdfs/others/%2e%2e%2fsecreto.pdf',
        '/pdfs/others/..%5Csecreto.pdf',
        '/pdfs/others/../secreto.pdf',
        '/pdfs/others/%2e%2e/secreto.pdf',
        '/pdfs/secreto.pdf',
        '/pdfs/others%2F..%2Fsecreto.pdf',
        `/pdfs/others/${fileName}%00`,
        `/pdfs/others%2F${fileName}`,
        `/pdfs/others/x%2F..%2F${fileName}`,
        '/images/..%2Fsecreto.pdf',
        '/images/%2e%2e/secreto.pdf',
        '/images/../secreto.pdf',
      ]) {
        for (const full of [path, path + search]) {
          const reply = await send('GET', full);
          expect([full, reply.status === 200]).toEqual([full, false]);
          expect(reply.body).not.toContain('secreto"');
          expect(reply.body).not.toBe('secreto');
        }
      }
    });
  });

  describe('servidor estático (S21)', () => {
    it('/pdfs ya no abre sin firma y /images sigue público', async () => {
      for (const sub of ['con_firma', 'others', 'documents', 'images']) {
        writeFileSync(file(sub, 'x.pdf'), 'privado');
      }
      writeFileSync(join(dir, 'x.pdf'), 'privado');
      writeFileSync(file('images', 'logo.png'), 'logo');

      for (const sub of ['con_firma', 'others', 'documents']) {
        expect((await send('GET', `/pdfs/${sub}/x.pdf`)).status).toBe(403);
      }
      for (const path of ['/pdfs/x.pdf', '/pdfs/images/logo.png']) {
        expect((await send('GET', path)).status).not.toBe(200);
      }
      const logo = await send('GET', '/images/logo.png');
      expect([logo.status, logo.body]).toEqual([200, 'logo']);
      expect(logo.headers['content-type']).toBe('image/png');
    });
  });
});
