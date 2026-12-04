/**
 * Lista das abas "Fichas e Pedidos" e "Pendência financeira" da página de
 * fichas (IGO-943, decisão do Igor de 04/12), pela RPC `vendas_listar`.
 *
 * Por que uma RPC só para as duas abas: a pendência financeira precisa somar a
 * ficha com os pedidos dela e os pagamentos de cada um, e paginar depois do
 * filtro. Isso só dá certo no servidor; no cliente, a página 1 poderia vir
 * vazia com pendências na página 5.
 *
 * Substitui useFichasProcessadas e usePedidosAvulsos, que alimentavam as abas
 * antigas "Processadas" e "Pedidos Avulsos".
 */
import { useInfiniteQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import type { FiltrosFichas } from '@/hooks/useFiltrosFichas';

const PAGE_SIZE = 15;

export type AbaVendas = 'fichas_pedidos' | 'pendencia_financeira';

export interface ItemVenda {
  /** ficha: ficha ativa, com os pedidos dela somados. pedido: pedido de ficha-fantasma. */
  tipo_item: 'ficha' | 'pedido';
  id: string;
  /** Na ficha, o próprio id; no pedido, a ficha-fantasma, que é a tela que abre. */
  ficha_id: string;
  codigo_ficha: string | null;
  nome_cliente: string | null;
  tipo: string | null;
  vendedor_id: string | null;
  vendedor_nome: string | null;
  created_at: string;
  valor_venda: number;
  valor_pedidos: number;
  qtd_pedidos: number;
  total: number;
  recebido: number;
  valor_aberto: number;
  aguardando_conferencia: boolean;
  pago: boolean;
}

type RpcSolta = (
  fn: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>;

// Mesmo motivo do cast em usePagamentosVenda: types.ts é gerado da produção,
// que ainda não tem vendas_listar.
const rpc = (fn: string, args: Record<string, unknown>) =>
  (supabase as unknown as { rpc: RpcSolta }).rpc(fn, args);

const numero = (v: unknown) => Number(v ?? 0);

export const useVendasListar = (
  aba: AbaVendas,
  search: string | undefined,
  filtros: FiltrosFichas,
  enabled: boolean = true,
) => {
  const { user } = useAuth();

  return useInfiniteQuery({
    queryKey: ['vendas-listar', aba, user?.id, search ?? '', filtros],
    queryFn: async ({ pageParam = 0 }): Promise<ItemVenda[]> => {
      if (!user?.id) return [];
      const { data, error } = await rpc('vendas_listar', {
        p_aba: aba,
        p_offset: pageParam,
        p_limit: PAGE_SIZE,
        p_search: search && search.length > 0 ? search : undefined,
        p_minhas: filtros.minhas,
        p_tipos: filtros.tipos.length > 0 ? filtros.tipos : undefined,
        p_data_inicio: filtros.dataInicio ?? undefined,
        p_data_fim: filtros.dataFim ?? undefined,
        p_unidade_id: filtros.unidadeId ?? undefined,
      });
      if (error) throw new Error(error.message);
      return ((data ?? []) as ItemVenda[]).map((i) => ({
        ...i,
        valor_venda: numero(i.valor_venda),
        valor_pedidos: numero(i.valor_pedidos),
        qtd_pedidos: numero(i.qtd_pedidos),
        total: numero(i.total),
        recebido: numero(i.recebido),
        valor_aberto: numero(i.valor_aberto),
      }));
    },
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => {
      if (lastPage.length < PAGE_SIZE) return undefined;
      return allPages.length * PAGE_SIZE;
    },
    enabled: enabled && !!user?.id,
    staleTime: 30 * 1000,
    refetchOnWindowFocus: false,
  });
};
