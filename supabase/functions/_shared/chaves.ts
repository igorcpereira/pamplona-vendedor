// =============================================================================
// Chaves do Supabase lidas num lugar só (IGO-915).
//
// Por que existe: o Supabase troca as chaves JWT antigas (`anon` e
// `service_role`) pelas novas (`sb_publishable_...` e `sb_secret_...`) e desliga
// as antigas até o fim de 2026, sem data exata. O Igor decidiu que ninguém
// desliga à mão (16/12/2026): tudo precisa estar nas novas antes disso. As edges
// liam a antiga direto do ambiente; aqui fica a regra de qual usar:
//
//   1. a chave nova `default`, que o Supabase põe no ambiente como JSON em
//      SUPABASE_SECRET_KEYS / SUPABASE_PUBLISHABLE_KEYS;
//   2. se ela faltar (ou o JSON vier quebrado), a antiga
//      (SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY).
//
// O supabase-js aceita as duas: manda a chave no `apikey` e, se for JWT, repete
// no `Authorization`.
//
// O que NÃO faz:
//   - Não compara a chave antiga recebida com a do ambiente. Depois que as
//     chaves novas foram criadas, a SUPABASE_SERVICE_ROLE_KEY que o ambiente
//     entrega a uma edge publicada de novo deixou de ser igual à que os outros
//     chamadores guardam (incidente da Revultra, 16/12/2026). Quem precisa aceitar
//     a antiga confere com o Auth: ver _shared/chamador.ts.
//   - Não desliga a antiga. Isso é do Supabase, sozinho, no fim de 2026.
//
// Padrão copiado de revultra-tech-provider/supabase/functions/_shared/chaves.ts e
// de grupo-desafio-escritorio#85. Lê o ambiente por `globalThis.Deno` para os
// testes poderem passar um ambiente falso.
// =============================================================================

export type LerEnv = (nome: string) => string | undefined;

const envPadrao: LerEnv = (nome) =>
  (globalThis as { Deno?: { env: { get(n: string): string | undefined } } }).Deno?.env.get(nome);

/** O JSON `{ nome: chave }` que o Supabase põe no ambiente. Inválido ou ausente vira `{}`. */
export function chavesNomeadas(json: string | undefined): Record<string, string> {
  if (!json) return {};
  try {
    const obj = JSON.parse(json);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const saida: Record<string, string> = {};
    for (const [nome, valor] of Object.entries(obj)) {
      if (typeof valor === 'string' && valor.trim()) saida[nome] = valor.trim();
    }
    return saida;
  } catch {
    return {};
  }
}

const naoVazia = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);

/** Chave de serviço (ignora RLS): a secreta nova `default`, senão a `service_role` antiga. */
export function chaveServico(env: LerEnv = envPadrao): string {
  const chave = chavesNomeadas(env('SUPABASE_SECRET_KEYS')).default ?? naoVazia(env('SUPABASE_SERVICE_ROLE_KEY'));
  // Erro com o nome das variáveis e nunca com valor: a mensagem pode ir para log.
  if (!chave) throw new Error('Chave de serviço ausente: defina SUPABASE_SECRET_KEYS ou SUPABASE_SERVICE_ROLE_KEY.');
  return chave;
}

/** Chave pública: a publishable nova `default`, senão a `anon` antiga. */
export function chavePublica(env: LerEnv = envPadrao): string {
  const chave = chavesNomeadas(env('SUPABASE_PUBLISHABLE_KEYS')).default ?? naoVazia(env('SUPABASE_ANON_KEY'));
  if (!chave) throw new Error('Chave pública ausente: defina SUPABASE_PUBLISHABLE_KEYS ou SUPABASE_ANON_KEY.');
  return chave;
}

/** Todas as secretas novas do projeto, com qualquer nome (default, crons, painel...). */
export function chavesSecretasNovas(env: LerEnv = envPadrao): string[] {
  return Object.values(chavesNomeadas(env('SUPABASE_SECRET_KEYS')));
}

/**
 * Headers para uma edge chamar outra como máquina. Vai sempre o `apikey`; o
 * Bearer só enquanto a chave em uso for a antiga (JWT). A secreta nova no Bearer
 * faria o gateway recusar uma edge com verify_jwt ligado ("Invalid JWT").
 */
export function headersDeServico(env: LerEnv = envPadrao): Record<string, string> {
  const chave = chaveServico(env);
  return chave.startsWith('sb_') ? { apikey: chave } : { apikey: chave, Authorization: `Bearer ${chave}` };
}
