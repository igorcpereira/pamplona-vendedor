// Testes do helper de chaves (IGO-915). Valores fictícios: nenhum é chave real.
import { assertEquals, assertThrows } from 'jsr:@std/assert@1';
import { chavePublica, chaveServico, chavesNomeadas, chavesSecretasNovas, headersDeServico, type LerEnv } from './chaves.ts';

const env = (m: Record<string, string>): LerEnv => (n) => m[n];

Deno.test('chaveServico: a nova (default do JSON) ganha da antiga', () => {
  const ler = env({
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_nova', crons: 'sb_secret_outra' }),
    SUPABASE_SERVICE_ROLE_KEY: 'eyJ.antiga.jwt',
  });
  assertEquals(chaveServico(ler), 'sb_secret_nova');
});

Deno.test('chaveServico: sem a nova, usa a antiga', () => {
  assertEquals(chaveServico(env({ SUPABASE_SERVICE_ROLE_KEY: 'eyJ.antiga.jwt' })), 'eyJ.antiga.jwt');
});

Deno.test('chaveServico: JSON quebrado, sem default ou default vazio cai na antiga', () => {
  const antiga = { SUPABASE_SERVICE_ROLE_KEY: 'antiga' };
  assertEquals(chaveServico(env({ ...antiga, SUPABASE_SECRET_KEYS: '{quebrado' })), 'antiga');
  assertEquals(chaveServico(env({ ...antiga, SUPABASE_SECRET_KEYS: JSON.stringify({ crons: 'x' }) })), 'antiga');
  assertEquals(chaveServico(env({ ...antiga, SUPABASE_SECRET_KEYS: JSON.stringify({ default: ' ' }) })), 'antiga');
  assertEquals(chaveServico(env({ ...antiga, SUPABASE_SECRET_KEYS: '["lista"]' })), 'antiga');
});

Deno.test('chaveServico: nenhuma levanta erro com o nome das variáveis e sem valor', () => {
  assertThrows(() => chaveServico(env({})), Error, 'SUPABASE_SECRET_KEYS ou SUPABASE_SERVICE_ROLE_KEY');
  assertThrows(() => chaveServico(env({ SUPABASE_SERVICE_ROLE_KEY: '  ' })), Error, 'SUPABASE_SECRET_KEYS');
});

Deno.test('chavePublica: nova, só a antiga, nenhuma', () => {
  assertEquals(
    chavePublica(env({ SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_nova' }), SUPABASE_ANON_KEY: 'anon' })),
    'sb_publishable_nova',
  );
  assertEquals(chavePublica(env({ SUPABASE_ANON_KEY: 'anon' })), 'anon');
  assertThrows(() => chavePublica(env({})), Error, 'SUPABASE_PUBLISHABLE_KEYS ou SUPABASE_ANON_KEY');
});

Deno.test('chavesSecretasNovas: todas as nomeadas, nenhuma antiga', () => {
  const ler = env({
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_a', painel: 'sb_secret_b', vazia: '' }),
    SUPABASE_SERVICE_ROLE_KEY: 'antiga',
  });
  assertEquals(chavesSecretasNovas(ler).sort(), ['sb_secret_a', 'sb_secret_b']);
  assertEquals(chavesNomeadas(undefined), {});
});

Deno.test('headersDeServico: a nova só no apikey; a antiga também no Bearer', () => {
  assertEquals(headersDeServico(env({ SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_a' }) })), { apikey: 'sb_secret_a' });
  assertEquals(headersDeServico(env({ SUPABASE_SERVICE_ROLE_KEY: 'eyJ.antiga.jwt' })), {
    apikey: 'eyJ.antiga.jwt',
    Authorization: 'Bearer eyJ.antiga.jwt',
  });
});
