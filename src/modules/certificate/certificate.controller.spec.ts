import {
  ForbiddenException,
  INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import request from 'supertest';
import type { App } from 'supertest/types';
import { CertificateController } from './certificate.controller';
import {
  CertificateService,
  type CertificateValidation,
} from './certificate.service';
import { EmisoresRepository } from '../emisores/emisores.repository';
import { EmisoresService } from '../emisores/emisores.service';
import { EncryptionService } from '../../common/services/encryption.service';
import { XmlSignerService } from '../sri/services/xml-signer.service';
import { JwtPayload, UserRole } from '../auth/dto/auth.dto';

// El módulo mutable: un `import * as` no admite spyOn
const fs = jest.requireActual<typeof import('fs')>('fs');

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';

const RUC_A = '1000000000001';
const RUC_B = '2000000000001';
const RUC_SHARED_A = '1100000000001';
const RUC_SHARED_B = '2200000000001';
// El mismo RUC en dos tenants; la fila de B va primero.
const RUC_DUP = '3000000000001';

const user = (tenantId: string | null, rol = UserRole.ADMIN): JwtPayload => ({
  sub: 'u',
  email: 'u@test.com',
  rol,
  tenantId,
});

const USERS: Record<string, JwtPayload> = {
  a: user(TENANT_A),
  b: user(TENANT_B),
  none: user(null),
  root: user(null, UserRole.SUPERADMIN),
};

interface Row {
  id: string;
  tenant_id: string | null;
  ruc: string;
  certificado_nombre: string | null;
}

type Alcance = 'todos' | { tenantId: string | null };

const seed = (): Row[] => [
  { id: 'ea', tenant_id: TENANT_A, ruc: RUC_A, certificado_nombre: 'a.p12' },
  { id: 'eb', tenant_id: TENANT_B, ruc: RUC_B, certificado_nombre: 'b.p12' },
  {
    id: 'sb',
    tenant_id: TENANT_B,
    ruc: RUC_SHARED_B,
    certificado_nombre: 'shared.p12',
  },
  {
    id: 'sa',
    tenant_id: TENANT_A,
    ruc: RUC_SHARED_A,
    certificado_nombre: 'shared.p12',
  },
  { id: 'db', tenant_id: TENANT_B, ruc: RUC_DUP, certificado_nombre: null },
  { id: 'da', tenant_id: TENANT_A, ruc: RUC_DUP, certificado_nombre: null },
];

/** Repositorio en memoria; el SQL real se prueba en `test/db`. */
class FakeRepository {
  rows = seed();

  private where(alcance: Alcance | undefined, match: (row: Row) => boolean) {
    return this.rows.filter(
      (row) =>
        match(row) &&
        (!alcance ||
          alcance === 'todos' ||
          (alcance.tenantId !== null && row.tenant_id === alcance.tenantId)),
    );
  }

  private publico(row: Row | undefined) {
    return (
      row && {
        ...row,
        razon_social: `Emisor ${row.id}`,
        tiene_certificado: row.certificado_nombre !== null,
        certificado_valido_hasta: null,
        certificado_sujeto: `CN=${row.id}`,
        created_at: new Date(),
        updated_at: new Date(),
      }
    );
  }

  findByRuc = jest.fn((ruc: string) =>
    Promise.resolve(this.publico(this.rows.find((r) => r.ruc === ruc))),
  );

  findByRucAndTenant = jest.fn((ruc: string, tenantId: string) =>
    Promise.resolve(
      this.publico(
        this.rows.find((r) => r.ruc === ruc && r.tenant_id === tenantId),
      ),
    ),
  );

  findResumenByCertificado = jest.fn((nombre: string, alcance?: Alcance) =>
    Promise.resolve(
      this.publico(
        this.where(alcance, (r) => r.certificado_nombre === nombre)[0],
      ),
    ),
  );

  findCertificadoNombresByTenant = jest.fn((tenantId: string) =>
    Promise.resolve(
      this.where({ tenantId }, (r) => r.certificado_nombre !== null).map(
        (r) => r.certificado_nombre!,
      ),
    ),
  );

  isCertificadoReferenciado = jest.fn((nombre: string, alcance: Alcance) =>
    Promise.resolve(
      this.where(alcance, (r) => r.certificado_nombre === nombre).length > 0,
    ),
  );

  clearCertificadoByNombre = jest.fn((nombre: string, alcance?: Alcance) => {
    const cleared = this.where(alcance, (r) => r.certificado_nombre === nombre);
    cleared.forEach((r) => (r.certificado_nombre = null));
    return Promise.resolve(
      cleared.map(({ id, ruc, tenant_id }) => ({ id, ruc, tenant_id })),
    );
  });

  linkCertificado = jest.fn(
    (id: string, data: { certificado_nombre: string }) =>
      this.link((r) => r.id === id, data.certificado_nombre),
  );

  linkCertificadoByRuc = jest.fn(
    (ruc: string, data: { certificado_nombre: string }) =>
      this.link((r) => r.ruc === ruc, data.certificado_nombre),
  );

  private link(match: (row: Row) => boolean, nombre: string) {
    const rows = this.rows.filter(match);
    const anteriores = rows.flatMap((r) => r.certificado_nombre ?? []);
    rows.forEach((r) => (r.certificado_nombre = nombre));
    return Promise.resolve(anteriores);
  }

  linked() {
    return Object.fromEntries(
      this.rows.map((r) => [r.id, r.certificado_nombre]),
    );
  }
}

const validation = (
  overrides: Partial<CertificateValidation> = {},
): CertificateValidation => ({
  isValid: true,
  isExpired: false,
  isNotYetValid: false,
  expiryDate: new Date('2031-01-01'),
  startDate: new Date('2020-01-01'),
  daysUntilExpiry: 1000,
  subject: { commonName: 'CN', organization: 'O', country: 'EC' },
  issuer: { commonName: 'CA', organization: 'O' },
  ...overrides,
});

const EXISTING = ['a.p12', 'b.p12', 'orphan.p12', 'shared.p12'];

/** Cuerpo de las respuestas, solo con lo que aquí se comprueba. */
interface Body {
  message: string;
  data: {
    fileName: string;
    certificates: { name: string; emisorRuc: string | null }[];
    total: number;
    pagination: Record<string, unknown> | null;
    emisores: { id: string; ruc: string }[];
    emisoresActualizados: number;
  };
}
const bodyOf = (res: { body: unknown }) => res.body as Body;

const notFound = (name: string) => `El certificado ${name} no existe`;

describe('CertificateController: propiedad de certificados', () => {
  const previousDir = process.env.CERTS_DIR;
  let dir: string;
  let app: INestApplication;
  let repository: FakeRepository;
  let validate: jest.SpyInstance;
  const emit = jest.fn();
  const encrypt = jest.fn();
  const clearEmisorCache = jest.fn();

  const files = () => readdirSync(dir).sort();
  const contents = () =>
    Object.fromEntries(
      files().map((f) => [f, readFileSync(join(dir, f), 'utf8')]),
    );
  const http = () => request(app.getHttpServer() as App);

  beforeEach(async () => {
    jest.clearAllMocks();
    dir = mkdtempSync(join(tmpdir(), 'cert-spec-'));
    process.env.CERTS_DIR = dir;
    EXISTING.forEach((f) => writeFileSync(join(dir, f), `original ${f}`));
    repository = new FakeRepository();
    encrypt.mockResolvedValue('iv:cifrado');

    const module = await Test.createTestingModule({
      controllers: [CertificateController],
      providers: [
        CertificateService,
        EmisoresService,
        { provide: EmisoresRepository, useValue: repository },
        { provide: EncryptionService, useValue: { encrypt } },
        { provide: XmlSignerService, useValue: { clearEmisorCache } },
        { provide: EventEmitter2, useValue: { emit } },
      ],
    }).compile();

    validate = jest
      .spyOn(module.get(CertificateService), 'validateCertificateExpiry')
      .mockReturnValue(validation());

    app = module.createNestApplication({ logger: false });
    app.use(
      (
        req: { headers: Record<string, string>; user?: JwtPayload },
        _res: unknown,
        next: () => void,
      ) => {
        req.user = USERS[req.headers['x-user']];
        next();
      },
    );
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    // Un solo puerto por test y en IPv4: si no, supertest abre uno por petición
    // y con procesos en paralelo puede responder el servidor de otro test.
    await app.listen(0, '127.0.0.1');
  });

  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  afterAll(() => {
    if (previousDir === undefined) delete process.env.CERTS_DIR;
    else process.env.CERTS_DIR = previousDir;
  });

  describe('list-certs (S14)', () => {
    const list = async (who: string, query = '') => {
      const res = await http()
        .get(`/certificates/list-certs${query}`)
        .set('x-user', who)
        .expect(200);
      return bodyOf(res).data;
    };
    const names = (data: { certificates: { name: string }[] }) =>
      data.certificates.map((c) => c.name).sort();

    it.each([
      ['a', ['a.p12', 'shared.p12']],
      ['b', ['b.p12', 'shared.p12']],
      ['none', []],
      ['root', EXISTING],
    ])('usuario %s ve solo lo suyo', async (who, expected) => {
      const data = await list(who);
      expect(names(data)).toEqual(expected);
      expect(data.total).toBe(expected.length);
      expect(data.pagination).toBeNull();
    });

    it('pagina y cuenta solo los archivos del tenant', async () => {
      const data = await list('a', '?page=2&limit=1');
      expect(data.total).toBe(2);
      expect(data.certificates).toHaveLength(1);
      expect(data.pagination).toEqual({
        page: 2,
        limit: 1,
        totalPages: 2,
        hasNextPage: false,
        hasPrevPage: true,
      });
    });

    it('no muestra datos del emisor de otro tenant en un archivo compartido', async () => {
      const shared = async (who: string) =>
        (await list(who)).certificates.find((c) => c.name === 'shared.p12')!
          .emisorRuc;
      expect(await shared('a')).toBe(RUC_SHARED_A);
      expect(await shared('b')).toBe(RUC_SHARED_B);
    });
  });

  describe.each([
    ['cert-info', 'get'],
    ['validate-cert', 'post'],
  ] as const)('%s (S14)', (route, method) => {
    const call = (who: string, name: string) => {
      const req = http()
        [method](`/certificates/${route}/${name}`)
        .set('x-user', who);
      return method === 'post' ? req.send({ password: 'x' }) : req;
    };

    it.each([
      ['a', 'a.p12'],
      ['a', 'shared.p12'],
      ['b', 'b.p12'],
      ['root', 'a.p12'],
      ['root', 'orphan.p12'],
    ])('usuario %s accede a %s', async (who, name) => {
      const res = await call(who, name);
      expect(res.status).toBeLessThan(300);
    });

    it.each([
      ['a', 'b.p12'],
      ['a', 'orphan.p12'],
      ['a', 'missing.p12'],
      ['b', 'a.p12'],
      ['none', 'a.p12'],
      ['none', 'orphan.p12'],
    ])('usuario %s recibe 404 por %s', async (who, name) => {
      const res = await call(who, name);
      expect(res.status).toBe(404);
      expect(bodyOf(res).message).toBe(notFound(name));
      expect(validate).not.toHaveBeenCalled();
    });
  });

  describe('delete-cert (S14, S15)', () => {
    const del = (who: string, name: string) =>
      http().delete(`/certificates/delete-cert/${name}`).set('x-user', who);

    it.each([
      ['a', 'b.p12'],
      ['a', 'orphan.p12'],
      ['a', 'missing.p12'],
      ['b', 'a.p12'],
      ['none', 'a.p12'],
      ['none', 'orphan.p12'],
    ])('usuario %s no puede borrar %s', async (who, name) => {
      const linked = repository.linked();
      const res = await del(who, name).expect(404);
      expect(bodyOf(res).message).toBe(notFound(name));
      expect(files()).toEqual(EXISTING);
      expect(repository.linked()).toEqual(linked);
      expect(emit).not.toHaveBeenCalled();
    });

    it.each([
      ['a', 'sa', 'sb', TENANT_A, RUC_SHARED_A],
      ['b', 'sb', 'sa', TENANT_B, RUC_SHARED_B],
    ])(
      'archivo compartido: %s limpia solo su emisor y el archivo sigue',
      async (who, mine, other, tenantId, ruc) => {
        const res = await del(who, 'shared.p12').expect(200);

        expect(bodyOf(res).data.emisores).toEqual([{ id: mine, ruc }]);
        expect(bodyOf(res).data.emisoresActualizados).toBe(1);
        expect(repository.linked()[mine]).toBeNull();
        expect(repository.linked()[other]).toBe('shared.p12');
        expect(contents()['shared.p12']).toBe('original shared.p12');
        expect(emit).toHaveBeenCalledWith('certificado.eliminado', {
          fileName: 'shared.p12',
          emisoresActualizados: 1,
          tenantId,
        });
      },
    );

    it('borra el archivo cuando ya nadie lo referencia', async () => {
      await del('a', 'shared.p12').expect(200);
      await del('b', 'shared.p12').expect(200);
      expect(files()).toEqual(['a.p12', 'b.p12', 'orphan.p12']);
    });

    it('ni SUPERADMIN puede nombrar un archivo por una ruta alternativa', async () => {
      for (const alias of [`./${EXISTING[1]}`, `../x/${EXISTING[1]}`]) {
        await http()
          .delete(`/certificates/delete-cert/${encodeURIComponent(alias)}`)
          .set('x-user', 'root')
          .expect(404);
      }
      expect(files()).toEqual(EXISTING);
      expect(repository.linked().eb).toBe(EXISTING[1]);
    });

    it('termina el borrado aunque el archivo no se pueda eliminar', async () => {
      jest
        .spyOn(app.get(CertificateService), 'deleteCertificate')
        .mockImplementation(() => {
          throw new Error('EPERM');
        });
      await http()
        .delete('/certificates/delete-cert/a.p12')
        .set('x-user', 'a')
        .expect(200);

      expect(repository.linked().ea).toBeNull();
      expect(emit).toHaveBeenCalledWith(
        'certificado.eliminado',
        expect.objectContaining({ tenantId: TENANT_A }),
      );
    });

    it('borra el archivo propio no compartido', async () => {
      await del('a', 'a.p12').expect(200);
      expect(files()).toEqual(['b.p12', 'orphan.p12', 'shared.p12']);
    });

    it.each([
      ['shared.p12', 2, null],
      ['b.p12', 1, TENANT_B],
      ['orphan.p12', 0, null],
    ])(
      'SUPERADMIN borra %s limpiando %i emisores',
      async (name, count, tenantId) => {
        const res = await del('root', name).expect(200);

        expect(bodyOf(res).data.emisoresActualizados).toBe(count);
        expect(Object.values(repository.linked())).not.toContain(name);
        expect(files()).toEqual(EXISTING.filter((f) => f !== name));
        expect(emit).toHaveBeenCalledWith('certificado.eliminado', {
          fileName: name,
          emisoresActualizados: count,
          tenantId,
        });
      },
    );

    it('SUPERADMIN recibe 404 por un archivo inexistente', async () => {
      await del('root', 'missing.p12').expect(404);
    });
  });

  describe('upload-cert (S15, S16)', () => {
    const upload = (
      who: string,
      fields: Record<string, string>,
      name = 'a.p12',
    ) => {
      const req = http().post('/certificates/upload-cert').set('x-user', who);
      Object.entries(fields).forEach(([key, value]) => {
        void req.field(key, value);
      });
      return req.attach('cert', Buffer.from('nuevo'), name);
    };
    const ok = (ruc: string) => ({ password: 'x', ruc });
    const added = () => files().filter((f) => !EXISTING.includes(f));
    const expectOriginalsIntact = () =>
      EXISTING.forEach((f) =>
        expect(readFileSync(join(dir, f), 'utf8')).toBe(`original ${f}`),
      );

    it('nunca sobrescribe: nombre único con el original como sufijo', async () => {
      const first = await upload('a', ok(RUC_DUP)).expect(201);
      const second = await upload('a', ok(RUC_DUP)).expect(201);
      const names = [bodyOf(first).data.fileName, bodyOf(second).data.fileName];

      names.forEach((n) => expect(n).toMatch(/^\d+_[0-9a-f]{32}_a\.p12$/));
      expect(names[0]).not.toBe(names[1]);
      // El primero quedó reemplazado: su clave privada no se conserva
      expect(added()).toEqual([names[1]]);
      expectOriginalsIntact();
      expect(repository.linked().da).toBe(names[1]);
    });

    it('al reemplazar borra el archivo anterior y ningún otro', async () => {
      await upload('a', ok(RUC_A)).expect(201);

      expect(files().filter((f) => EXISTING.includes(f))).toEqual(
        EXISTING.filter((f) => f !== 'a.p12'),
      );
    });

    it('al reemplazar conserva el archivo anterior si otro emisor lo usa', async () => {
      await upload('a', ok(RUC_SHARED_A)).expect(201);

      expectOriginalsIntact();
      expect(repository.linked().sb).toBe('shared.p12');
    });

    it('SUPERADMIN borra los archivos anteriores de todos los emisores del RUC', async () => {
      await upload('a', ok(RUC_DUP)).expect(201);
      await upload('b', ok(RUC_DUP)).expect(201);
      expect(added()).toHaveLength(2);

      const res = await upload('root', ok(RUC_DUP)).expect(201);
      expect(added()).toEqual([bodyOf(res).data.fileName]);
      expectOriginalsIntact();
    });

    it('el certificado queda vinculado aunque no se pueda borrar el anterior', async () => {
      rmSync(join(dir, 'a.p12'));
      const res = await upload('a', ok(RUC_A)).expect(201);

      expect(repository.linked().ea).toBe(bodyOf(res).data.fileName);
      expect(added()).toEqual([bodyOf(res).data.fileName]);
    });

    it.each([
      [`${'x'.repeat(230)}.p12`, `${'x'.repeat(100)}.p12`],
      ['.p12', '.p12'],
      ['Mi Firma.P12', '_Mi_Firma.p12'],
    ])('el nombre %s cabe en la columna', async (original, suffix) => {
      const res = await upload('a', ok(RUC_A), original).expect(201);
      const fileName = bodyOf(res).data.fileName;

      expect(fileName.length).toBeLessThanOrEqual(255);
      expect(fileName.endsWith(suffix)).toBe(true);
      expect(added()).toEqual([fileName]);
    });

    it.each([
      ['a', RUC_A, 'ea', TENANT_A],
      ['b', RUC_B, 'eb', TENANT_B],
      ['a', RUC_DUP, 'da', TENANT_A],
      ['b', RUC_DUP, 'db', TENANT_B],
      ['root', RUC_A, 'ea', TENANT_A],
    ])(
      'usuario %s con RUC %s vincula solo el emisor %s',
      async (who, ruc, id, tenantId) => {
        const before = repository.linked();
        const res = await upload(who, ok(ruc)).expect(201);
        const fileName = bodyOf(res).data.fileName;

        expect(repository.linked()).toEqual({ ...before, [id]: fileName });
        expect(clearEmisorCache).toHaveBeenCalledWith(ruc);
        expect(emit).toHaveBeenCalledWith(
          'certificado.subido',
          expect.objectContaining({ fileName, tenantId }),
        );
      },
    );

    it('SUPERADMIN vincula todos los emisores del RUC', async () => {
      const res = await upload('root', ok(RUC_DUP)).expect(201);
      const fileName = bodyOf(res).data.fileName;

      expect(repository.linked()).toMatchObject({
        da: fileName,
        db: fileName,
      });
    });

    const fails = async (
      who: string,
      fields: Record<string, string>,
      status: number,
    ) => {
      const linked = repository.linked();
      const res = await upload(who, fields).expect(status);

      expect(files()).toEqual(EXISTING);
      expectOriginalsIntact();
      expect(repository.linked()).toEqual(linked);
      expect(emit).not.toHaveBeenCalled();
      return bodyOf(res);
    };

    it.each([
      ['sin contraseña', 'a', { ruc: RUC_A }, 400],
      ['sin RUC', 'a', { password: 'x' }, 400],
      ['con RUC mal formado', 'a', { password: 'x', ruc: '1' }, 400],
      ['con un campo de más', 'a', { ...ok(RUC_A), extra: '1' }, 400],
      ['con un RUC inexistente', 'a', ok('9999999999999'), 404],
      ['con RUC de otro tenant', 'b', ok(RUC_A), 403],
      ['de un usuario sin tenant', 'none', ok(RUC_A), 403],
      ['de SUPERADMIN con RUC inexistente', 'root', ok('9999999999999'), 404],
    ])('borra el archivo nuevo %s', async (_case, who, fields, status) => {
      await fails(who, fields, status);
    });

    it.each(['ENOSPC', 'EEXIST'])(
      'un fallo %s al guardar responde 500 sin exponer la ruta del servidor',
      async (code) => {
        const write = jest
          .spyOn(fs, 'writeFileSync')
          .mockImplementationOnce((path) => {
            throw Object.assign(
              new Error(`${code}: open '${path as string}'`),
              {
                code,
              },
            );
          });
        const remove = jest.spyOn(fs, 'rmSync');
        const body = await fails('a', ok(RUC_A), 500);

        expect(body.message).toBe(
          'No se pudo guardar el certificado. Intente nuevamente.',
        );
        // Si el archivo ya existía es de otro y no se borra
        expect(remove).toHaveBeenCalledTimes(code === 'EEXIST' ? 0 : 1);
        write.mockRestore();
        remove.mockRestore();
      },
    );

    it('una subida cortada no deja nada en el disco', async () => {
      const boundary = 'XB';
      const body =
        `--${boundary}\r\nContent-Disposition: form-data; name="cert"; filename="${EXISTING[0]}"\r\n` +
        `Content-Type: application/octet-stream\r\n\r\n${'x'.repeat(100000)}`;
      await http()
        .post('/certificates/upload-cert')
        .set('x-user', 'a')
        .set('Content-Type', `multipart/form-data; boundary=${boundary}`)
        .send(body)
        .expect(400);
      await new Promise((done) => setTimeout(done, 200));

      expect(files()).toEqual(EXISTING);
      expectOriginalsIntact();
    });

    it('borra el archivo nuevo si el certificado no es válido', async () => {
      validate.mockReturnValue(
        validation({ isValid: false, reason: 'expirado' }),
      );
      const body = await fails('a', ok(RUC_A), 400);
      expect(body.message).toBe('Certificado no válido: expirado');
    });

    it('borra el archivo nuevo si la contraseña es incorrecta', async () => {
      validate.mockImplementation(() => {
        throw new Error('MAC');
      });
      const body = await fails('a', ok(RUC_A), 400);
      expect(body.message).toBe(
        'Error al validar el certificado: MAC. Verifique la contraseña.',
      );
    });

    it.each([
      [new NotFoundException('no está'), 404],
      [new ForbiddenException('no'), 403],
    ])('conserva el status de %s', async (error, status) => {
      validate.mockImplementation(() => {
        throw error;
      });
      const body = await fails('a', ok(RUC_A), status);
      expect(body.message).toBe(error.message);
    });

    it('si no se pudo vincular responde error y borra el archivo nuevo', async () => {
      encrypt.mockRejectedValue(new Error('detalle interno'));
      const body = await fails('a', ok(RUC_A), 500);
      expect(body.message).toBe(
        'No se pudo vincular el certificado al emisor. Intente nuevamente.',
      );
    });
  });
});
