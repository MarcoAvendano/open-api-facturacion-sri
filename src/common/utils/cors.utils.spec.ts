import { Controller, Get, Post, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { createCorsDelegate } from './cors.utils';

@Controller()
class ProbeController {
  @Get(['pdfs/others/a', 'emisores', 'pdfs-otros'])
  get() {
    return 'ok';
  }

  @Post('pdfs/others/a')
  post() {
    return 'ok';
  }
}

describe('createCorsDelegate', () => {
  let app: INestApplication;
  const ORIGIN = 'https://app.test';

  const start = async (isProduction: boolean) => {
    const module = await Test.createTestingModule({
      controllers: [ProbeController],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.enableCors(createCorsDelegate([ORIGIN], isProduction));
    await app.listen(0, '127.0.0.1');
    return request(app.getHttpServer() as App);
  };

  afterEach(() => app.close());

  it('en producción abre sin Origin solo la lectura de /pdfs/', async () => {
    const http = await start(true);
    await http.get('/pdfs/others/a').expect(200);
    await http.head('/pdfs/others/a').expect(200);
    await http.get('/emisores').expect(500);
    await http.get('/pdfs-otros').expect(500);
    await http.post('/pdfs/others/a').expect(500);
  });

  it('en producción acepta un Origin permitido y rechaza otro en toda ruta', async () => {
    const http = await start(true);
    for (const path of ['/emisores', '/pdfs/others/a']) {
      const ok = await http.get(path).set('Origin', ORIGIN).expect(200);
      expect(ok.headers['access-control-allow-origin']).toBe(ORIGIN);
      expect(ok.headers['access-control-allow-credentials']).toBe('true');
      await http.get(path).set('Origin', 'https://otro.test').expect(500);
    }
  });

  it('fuera de producción no exige Origin', async () => {
    const http = await start(false);
    await http.get('/emisores').expect(200);
    await http.get('/emisores').set('Origin', 'https://otro.test').expect(500);
  });

  it('en producción acepta sin Origin una petición con X-API-Key', async () => {
    const http = await start(true);
    await http.get('/emisores').set('X-API-Key', 'k').expect(200);
    await http.get('/emisores').set('X-API-Key', '').expect(200);
    await http.post('/pdfs/others/a').set('X-API-Key', 'k').expect(201);
    await http
      .get('/emisores')
      .set('X-API-Key', 'k')
      .set('Origin', 'https://otro.test')
      .expect(500);
  });

  it('no permite X-API-Key a los navegadores', async () => {
    const http = await start(true);
    const res = await http
      .options('/emisores')
      .set('Origin', ORIGIN)
      .expect(204);
    expect(res.headers['access-control-allow-headers']).toBe(
      'Content-Type,Authorization,X-Tenant-ID,X-Output-Format',
    );
  });
});
