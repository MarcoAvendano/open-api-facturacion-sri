/** `%`, `_` y `\` son comodines de LIKE: se escapan para buscarlos como texto. */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, '\\$&');

/** Patrón de LIKE para buscar `text` en cualquier parte. */
export const contains = (text: string) => `%${escapeLike(text)}%`;
