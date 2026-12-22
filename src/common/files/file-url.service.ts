import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, hkdfSync, timingSafeEqual } from 'crypto';

/** Separa esta clave de cualquier otro uso del secreto JWT. */
const KEY_PURPOSE = 'pdf-download-url/v1';

/** Enlaces de descarga firmados, que abren sin cabecera de autenticación. */
@Injectable()
export class FileUrlService {
  private readonly publicUrl: string;
  private readonly ttlSeconds: number;
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    this.publicUrl = config.get<string>('publicUrl')!;
    this.ttlSeconds = config.get<number>('pdfUrls.ttlSeconds')!;
    this.key = Buffer.from(
      hkdfSync(
        'sha256',
        config.get<string>('jwt.secret')!,
        '',
        KEY_PURPOSE,
        32,
      ),
    );
  }

  sign(type: string, fileName: string): string {
    const expires = String(Math.floor(Date.now() / 1000) + this.ttlSeconds);
    const signature = this.signature(type, fileName, expires);

    return `${this.publicUrl}/pdfs/${type}/${encodeURIComponent(fileName)}?expires=${expires}&signature=${signature}`;
  }

  /** `expires` y `signature` llegan de la query: pueden ser cualquier cosa. */
  verify(
    type: string,
    fileName: string,
    expires: unknown,
    signature: unknown,
  ): boolean {
    if (
      typeof expires !== 'string' ||
      typeof signature !== 'string' ||
      !/^[1-9]\d*$/.test(expires)
    ) {
      return false;
    }

    const expected = Buffer.from(this.signature(type, fileName, expires));
    const received = Buffer.from(signature);

    return (
      received.length === expected.length &&
      timingSafeEqual(received, expected) &&
      Number(expires) > Date.now() / 1000
    );
  }

  private signature(type: string, fileName: string, expires: string): string {
    return createHmac('sha256', this.key)
      .update(JSON.stringify([type, fileName, expires]))
      .digest('base64url');
  }
}
