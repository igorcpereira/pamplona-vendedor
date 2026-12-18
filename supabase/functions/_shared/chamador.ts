// =============================================================================
// Quem está chamando a edge: usuário logado ou máquina (IGO-915).
//
// Por que existe: a `criar-cliente` é chamada pelo app do vendedor (JWT do
// usuário) e pela `salvar-ficha` (máquina). Até aqui a porta era o verify_jwt do
// gateway, e a `salvar-ficha` mandava o JWT service_role no Bearer. A secreta
// nova (`sb_secret_...`) não é JWT: no Bearer, o gateway a recusa. Por isso a
// `criar-cliente` passa a ter verify_jwt desligado e a porta fica aqui, no código.
//
// Aceita, nesta ordem:
//   1. uma secreta nova do projeto (qualquer nome) no `apikey` ou no Bearer;
//   2. um JWT com role `service_role` que a API de administração do Auth aceite
//      (é como a chave antiga continua valendo enquanto o Supabase não a
//      desligar, e para de valer sozinha quando ele desligar);
//   3. um JWT de usuário que o Auth reconheça (`/auth/v1/user`, o mesmo que
//      `auth.getUser`), devolvendo o id dele.
//
// O que NÃO faz:
//   - Não compara a chave antiga com a SUPABASE_SERVICE_ROLE_KEY do ambiente. Esse
//     valor muda quando a edge é publicada de novo depois da criação das chaves
//     novas, e a comparação derrubou os crons da Revultra em 16/12/2026.
//   - Não aceita a `anon`/publishable sozinha: ela é pública. O passo 3 recusa a
//     anon porque ela não tem usuário.
//   - Não decide permissão de negócio (qual vendedor pode o quê). Só identifica.
//
// A rede entra por parâmetro (`ConferirNoAuth`) para os testes rodarem sem ela.
// =============================================================================

import { chavePublica, chavesSecretasNovas, type LerEnv } from './chaves.ts';

export type Chamador = { tipo: 'usuario'; id: string } | { tipo: 'maquina' };

export interface ConferirNoAuth {
  /** true se a API de administração do Auth aceitar o token (só service_role passa). */
  servico(token: string): Promise<boolean>;
  /** id do usuário dono do JWT, ou null se o Auth não o reconhecer. */
  usuario(token: string): Promise<string | null>;
}

const envPadrao: LerEnv = (nome) =>
  (globalThis as { Deno?: { env: { get(n: string): string | undefined } } }).Deno?.env.get(nome);

/** O `role` de um JWT, sem conferir a assinatura (quem confere é o Auth). */
export function papelDoJwt(token: string): string | null {
  const partes = token.split('.');
  if (partes.length !== 3) return null;
  try {
    const b64 = partes[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)));
    return typeof json?.role === 'string' ? json.role : null;
  } catch {
    return null;
  }
}

/** Comparação em tempo constante: o tempo de resposta não revela quantos caracteres batem. */
function mesmoValor(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

function bearerDe(req: Request): string {
  return (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
}

/** Conferência real, pela API do Auth do projeto. */
export function conferirNoAuthPadrao(env: LerEnv = envPadrao): ConferirNoAuth {
  const base = (env('SUPABASE_URL') ?? '').replace(/\/$/, '');
  return {
    async servico(token) {
      if (!base) return false;
      try {
        const r = await fetch(`${base}/auth/v1/admin/users?per_page=1`, {
          headers: { apikey: token, Authorization: `Bearer ${token}` },
        });
        await r.body?.cancel();
        return r.ok;
      } catch {
        return false;
      }
    },
    async usuario(token) {
      if (!base) return null;
      try {
        const r = await fetch(`${base}/auth/v1/user`, {
          headers: { apikey: chavePublica(env), Authorization: `Bearer ${token}` },
        });
        if (!r.ok) {
          await r.body?.cancel();
          return null;
        }
        const u = await r.json();
        return typeof u?.id === 'string' && u.id ? u.id : null;
      } catch {
        return null;
      }
    },
  };
}

// JWTs service_role já aceitos neste worker. Só guarda os aceitos: um recusado
// é perguntado de novo, para uma falha de rede não travar a máquina até reiniciar.
const servicoValidado = new Set<string>();

export async function identificarChamador(
  req: Request,
  env: LerEnv = envPadrao,
  conferir: ConferirNoAuth = conferirNoAuthPadrao(env),
): Promise<Chamador | null> {
  const bearer = bearerDe(req);
  const apikey = (req.headers.get('apikey') ?? '').trim();

  // 1. Secreta nova. Compara tudo com tudo, sem atalho, para o tempo não dizer qual casou.
  let casou = false;
  for (const aceita of chavesSecretasNovas(env)) {
    for (const recebida of [bearer, apikey]) {
      if (recebida) casou = mesmoValor(recebida, aceita) || casou;
    }
  }
  if (casou) return { tipo: 'maquina' };

  if (!bearer) return null;

  // 2. JWT service_role (a chave antiga), confirmado pelo Auth.
  if (papelDoJwt(bearer) === 'service_role') {
    if (servicoValidado.has(bearer)) return { tipo: 'maquina' };
    if (await conferir.servico(bearer)) {
      servicoValidado.add(bearer);
      return { tipo: 'maquina' };
    }
    return null;
  }

  // 3. JWT de usuário.
  const id = await conferir.usuario(bearer);
  return id ? { tipo: 'usuario', id } : null;
}
