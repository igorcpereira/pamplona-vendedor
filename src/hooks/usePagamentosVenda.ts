/**
 * Leitura e lançamento dos pagamentos de uma venda (ficha ou pedido), IGO-943.
 *
 * Por que a chamada é feita com um cast: as RPCs `pagamentos_*` só existem na
 * preview branch do Supabase até a virada (o banco de produção não as tem), e o
 * `types.ts` é gerado da produção. Regenerar o tipo a partir da preview traria
 * junto o drift dela. O cast fica só aqui, com os tipos do núcleo no lugar.
 *
 * O que NÃO faz: não salva a ficha nem o pedido. Quem chama salva primeiro pelo
 * caminho de sempre e só depois chama `lancarPagamentos`. Se o lançamento
 * falhar, a venda já está salva e os pendentes continuam na tela para tentar de
 * novo (plano, seção 3.1: atomicidade fica para a virada).
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { supabase } from '@/integrations/supabase/client';
import type { PagamentoPendente, PagamentoSalvo, Selo, VendaDoConjunto } from '@/lib/pagamentos';

export type VendaRef = { fichaId: string } | { pedidoId: string };

export interface PagamentosDaVenda {
  total_venda: number;
  garantia_lida: number;
  recebido: number;
  valor_aberto: number;
  selo: Selo;
  pagamentos: PagamentoSalvo[];
}

/** pagamentos_do_conjunto: a ficha mais os pedidos ativos dela, como uma compra só. */
export interface PagamentosDoConjunto extends PagamentosDaVenda {
  vendas: VendaDoConjunto[];
}

type RpcSolta = (
  fn: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>;

const rpc = (fn: string, args: Record<string, unknown>) =>
  (supabase as unknown as { rpc: RpcSolta }).rpc(fn, args);

const argsDaVenda = (v: VendaRef) =>
  'fichaId' in v ? { p_ficha_id: v.fichaId } : { p_pedido_id: v.pedidoId };

const chaveDaVenda = (v: VendaRef | undefined) =>
  ['pagamentos-venda', v ? ('fichaId' in v ? `ficha:${v.fichaId}` : `pedido:${v.pedidoId}`) : 'nenhuma'];

export const usePagamentosVenda = (venda: VendaRef | undefined) => {
  return useQuery({
    queryKey: chaveDaVenda(venda),
    queryFn: async (): Promise<PagamentosDaVenda> => {
      const { data, error } = await rpc('pagamentos_da_venda', argsDaVenda(venda as VendaRef));
      if (error) throw new Error(error.message);
      const d = data as PagamentosDaVenda;
      // numeric chega como number pelo jsonb, mas o valor de cada pagamento
      // vem do to_jsonb da linha: garantir número evita somar texto.
      return {
        ...d,
        total_venda: Number(d.total_venda),
        garantia_lida: Number(d.garantia_lida),
        recebido: Number(d.recebido),
        valor_aberto: Number(d.valor_aberto),
        pagamentos: (d.pagamentos ?? []).map((p) => ({ ...p, valor: Number(p.valor), parcelas: Number(p.parcelas) })),
      };
    },
    enabled: !!venda,
    staleTime: 30 * 1000,
  });
};

/** Grava os pendentes de uma venda, todos ou nenhum. Devolve os ids na ordem. */
export const useLancarPagamentos = () => {
  const queryClient = useQueryClient();
  return useCallback(
    async (venda: VendaRef, pendentes: PagamentoPendente[]): Promise<string[]> => {
      if (pendentes.length === 0) return [];
      const { data, error } = await rpc('pagamentos_lancar', {
        ...argsDaVenda(venda),
        p_origem: 'app_vendedor',
        p_pagamentos: pendentes.map((p) => ({
          forma: p.forma,
          valor: p.valor,
          parcelas: p.parcelas,
          natureza: p.natureza,
        })),
      });
      if (error) throw new Error(error.message);
      // Prefixo inteiro: o pagamento de um pedido também muda o conjunto da
      // ficha dele (pagamentos_do_conjunto), que fica sob a mesma raiz.
      await queryClient.invalidateQueries({ queryKey: ['pagamentos-venda'] });
      await queryClient.invalidateQueries({ queryKey: ['vendas-listar'] });
      return (data as string[]) ?? [];
    },
    [queryClient],
  );
};

const numerico = (p: PagamentoSalvo): PagamentoSalvo => ({ ...p, valor: Number(p.valor), parcelas: Number(p.parcelas) });

/**
 * Conjunto da ficha (IGO-943, 04/12). `versaoPedidos` entra na chave: criar,
 * editar ou inativar um pedido muda o total do conjunto, e o modal do pedido
 * só invalida a lista de pedidos.
 */
export const usePagamentosConjunto = (fichaId: string | undefined, versaoPedidos = '') => {
  return useQuery({
    queryKey: ['pagamentos-venda', `conjunto:${fichaId ?? 'nenhuma'}`, versaoPedidos],
    queryFn: async (): Promise<PagamentosDoConjunto> => {
      const { data, error } = await rpc('pagamentos_do_conjunto', { p_ficha_id: fichaId });
      if (error) throw new Error(error.message);
      const d = data as PagamentosDoConjunto;
      return {
        ...d,
        total_venda: Number(d.total_venda),
        garantia_lida: Number(d.garantia_lida),
        recebido: Number(d.recebido),
        valor_aberto: Number(d.valor_aberto),
        vendas: (d.vendas ?? []).map((v) => ({
          ...v, total: Number(v.total), recebido: Number(v.recebido), valor_aberto: Number(v.valor_aberto),
        })),
        pagamentos: (d.pagamentos ?? []).map(numerico),
      };
    },
    enabled: !!fichaId,
    staleTime: 30 * 1000,
  });
};

/**
 * Grava os pendentes do bloco da ficha por pagamentos_lancar_ficha: o banco
 * divide cada pagamento entre a ficha e os pedidos ativos. Todos ou nenhum.
 */
export const useLancarPagamentosFicha = () => {
  const queryClient = useQueryClient();
  return useCallback(
    async (fichaId: string, pendentes: PagamentoPendente[]): Promise<string[]> => {
      if (pendentes.length === 0) return [];
      const { data, error } = await rpc('pagamentos_lancar_ficha', {
        p_ficha_id: fichaId,
        p_origem: 'app_vendedor',
        p_pagamentos: pendentes.map((p) => ({
          forma: p.forma,
          valor: p.valor,
          parcelas: p.parcelas,
          natureza: p.natureza,
        })),
      });
      if (error) throw new Error(error.message);
      await queryClient.invalidateQueries({ queryKey: ['pagamentos-venda'] });
      await queryClient.invalidateQueries({ queryKey: ['vendas-listar'] });
      return (data as string[]) ?? [];
    },
    [queryClient],
  );
};
