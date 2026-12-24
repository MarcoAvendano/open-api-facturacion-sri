export const LOGO_MAX_BYTES = 1024 * 1024;

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const JPEG = Buffer.from('ffd8ff', 'hex');

/** Tipo según los primeros bytes; el nombre y el tipo declarados no cuentan. */
export function tipoDeLogo(
  archivo: Buffer,
): 'image/png' | 'image/jpeg' | undefined {
  if (archivo.subarray(0, PNG.length).equals(PNG)) return 'image/png';
  if (archivo.subarray(0, JPEG.length).equals(JPEG)) return 'image/jpeg';
  return undefined;
}

type Medidas = { ancho: number; alto: number };

/** En PNG, la cabecera IHDR; en JPEG, el primer segmento SOF. */
function leerMedidas(imagen: Buffer): Medidas | undefined {
  if (tipoDeLogo(imagen) === 'image/png') {
    return imagen.length >= 24
      ? { ancho: imagen.readUInt32BE(16), alto: imagen.readUInt32BE(20) }
      : undefined;
  }
  let i = 2;
  while (i + 9 <= imagen.length && imagen[i] === 0xff) {
    const marca = imagen[i + 1];
    // Relleno entre segmentos
    if (marca === 0xff) {
      i += 1;
      continue;
    }
    // SOF0 a SOF15, salvo DHT (C4), JPG (C8) y DAC (CC)
    if (marca >= 0xc0 && marca <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marca)) {
      return {
        alto: imagen.readUInt16BE(i + 5),
        ancho: imagen.readUInt16BE(i + 7),
      };
    }
    i += 2 + imagen.readUInt16BE(i + 2);
  }
  return undefined;
}

/**
 * Medidas con las que cabe en la caja sin deformarse ni ampliarse. Se calculan
 * aquí porque el conversor de PDF no respeta max-width ni max-height.
 */
export function ajustarLogo(
  imagen: Buffer,
  maxAncho: number,
  maxAlto: number,
): Medidas | undefined {
  const medidas = leerMedidas(imagen);
  if (!medidas?.ancho || !medidas.alto) return undefined;
  const escala = Math.min(1, maxAncho / medidas.ancho, maxAlto / medidas.alto);
  return {
    ancho: Math.max(1, Math.round(medidas.ancho * escala)),
    alto: Math.max(1, Math.round(medidas.alto * escala)),
  };
}
