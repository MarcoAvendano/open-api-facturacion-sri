import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { QueryTenantsDto } from './tenant.dto';

describe('QueryTenantsDto', () => {
  const parse = async (query: object) => {
    const dto = plainToInstance(QueryTenantsDto, query);
    return { dto, errors: await validate(dto) };
  };

  it.each([
    ['  acme  ', 'acme'],
    ['   ', undefined],
    ['', undefined],
  ])('normaliza la búsqueda %j', async (q, expected) => {
    const { dto, errors } = await parse({ q });
    expect(errors).toEqual([]);
    expect(dto.q).toBe(expected);
  });

  it('acepta 100 caracteres y rechaza 101', async () => {
    expect((await parse({ q: 'a'.repeat(100) })).errors).toEqual([]);
    expect((await parse({ q: 'a'.repeat(101) })).errors).toHaveLength(1);
  });

  it('rechaza una búsqueda repetida en la URL', async () => {
    expect((await parse({ q: ['a', 'b'] })).errors).toHaveLength(1);
  });
});
