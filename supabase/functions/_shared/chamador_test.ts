// Testes da trava da criar-cliente (IGO-915). Valores fictícios; a rede é falsa.
import { assertEquals } from 'jsr:@std/assert@1';
import { identificarChamador, papelDoJwt, type ConferirNoAuth } from './chamador.ts';
import type { LerEnv } from './chaves.ts';

const env: LerEnv = (n) =>
  ({
    SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_default', painel: 'sb_secret_painel' }),
    // O valor do ambiente NÃO é usado para aceitar a antiga: ver o teste do JWT abaixo.
    SUPABASE_SERVICE_ROLE_KEY: 'valor-do-ambiente-que-mudou',
    SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_x' }),
  })[n];

// JWT sem assinatura válida, só com o payload que interessa.
const jwt = (payload: Record<string, unknown>) =>
  `h.${btoa(JSON.stringify(payload)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.s`;

const SERVICE = jwt({ role: 'service_role', ref: 'teste' });
const SERVICE_FALSO = jwt({ role: 'service_role', ref: 'forjado' });
const USUARIO = jwt({ role: 'authenticated', sub: 'u-1' });
const ANON = jwt({ role: 'anon' });

function auth(): ConferirNoAuth & { chamadas: string[] } {
  const chamadas: string[] = [];
  return {
    chamadas,
    servico(t) {
      chamadas.push('servico');
      return Promise.resolve(t === SERVICE);
    },
    usuario(t) {
      chamadas.push('usuario');
      return Promise.resolve(t === USUARIO ? 'u-1' : null);
    },
  };
}

const req = (h: Record<string, string>) => new Request('http://x/criar-cliente', { method: 'POST', headers: h });

Deno.test('secreta nova no apikey é máquina, sem perguntar ao Auth', async () => {
  const a = auth();
  assertEquals(await identificarChamador(req({ apikey: 'sb_secret_default' }), env, a), { tipo: 'maquina' });
  assertEquals(await identificarChamador(req({ apikey: 'sb_secret_painel' }), env, a), { tipo: 'maquina' });
  assertEquals(a.chamadas, []);
});

Deno.test('secreta nova no Bearer também passa', async () => {
  assertEquals(await identificarChamador(req({ Authorization: 'Bearer sb_secret_default' }), env, auth()), { tipo: 'maquina' });
});

Deno.test('secreta errada ou publishable no apikey, sem Bearer: recusa', async () => {
  assertEquals(await identificarChamador(req({ apikey: 'sb_secret_errada' }), env, auth()), null);
  assertEquals(await identificarChamador(req({ apikey: 'sb_publishable_x' }), env, auth()), null);
  assertEquals(await identificarChamador(req({}), env, auth()), null);
});

Deno.test('JWT service_role antigo passa se o Auth confirmar, sem comparar com o ambiente', async () => {
  const a = auth();
  assertEquals(await identificarChamador(req({ Authorization: `Bearer ${SERVICE}` }), env, a), { tipo: 'maquina' });
  assertEquals(a.chamadas, ['servico']);
});

Deno.test('JWT service_role que o Auth recusa: fora, e não cai no caminho de usuário', async () => {
  const a = auth();
  assertEquals(await identificarChamador(req({ Authorization: `Bearer ${SERVICE_FALSO}` }), env, a), null);
  assertEquals(a.chamadas, ['servico']);
});

Deno.test('service_role já confirmado não pergunta de novo', async () => {
  const a = auth();
  await identificarChamador(req({ Authorization: `Bearer ${SERVICE}` }), env, a);
  assertEquals(a.chamadas, []);
});

Deno.test('JWT de usuário reconhecido pelo Auth devolve o id', async () => {
  const a = auth();
  assertEquals(
    await identificarChamador(req({ Authorization: `Bearer ${USUARIO}`, apikey: 'sb_publishable_x' }), env, a),
    { tipo: 'usuario', id: 'u-1' },
  );
  assertEquals(a.chamadas, ['usuario']);
});

Deno.test('anon ou token inválido no Bearer: recusa', async () => {
  assertEquals(await identificarChamador(req({ Authorization: `Bearer ${ANON}` }), env, auth()), null);
  assertEquals(await identificarChamador(req({ Authorization: 'Bearer lixo' }), env, auth()), null);
});

Deno.test('papelDoJwt lê o role e devolve null para o que não é JWT', () => {
  assertEquals(papelDoJwt(SERVICE), 'service_role');
  assertEquals(papelDoJwt('sb_secret_x'), null);
  assertEquals(papelDoJwt('a.!!!.c'), null);
});
