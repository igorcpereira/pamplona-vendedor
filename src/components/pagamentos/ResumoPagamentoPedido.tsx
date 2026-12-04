/**
 * Selo e saldos de um pedido na lista "Pedidos Avulsos" da ficha (design v38,
 * "Ficha com pedido"). O pedido tem pagamento próprio, que não soma no da
 * ficha: a nota no fim diz isso ao vendedor.
 *
 * Uma leitura por pedido: uma ficha tem poucos pedidos, e assim o card reflete
 * o que o PedidoModal acabou de lançar (a chave de cache é a mesma).
 */
import { usePagamentosVenda } from '@/hooks/usePagamentosVenda';
import { formatarMoeda, resumirVenda, vendaPagaSemValor } from '@/lib/pagamentos';
import { SeloPagamento } from './BlocoPagamentos';

function useResumoPedido(pedidoId: string, total: number) {
  const { data } = usePagamentosVenda({ pedidoId });
  if (!data) return null;
  return resumirVenda({ total, garantiaLida: 0, salvos: data.pagamentos, pendentes: [], pagaSemValor: vendaPagaSemValor(data) });
}

export function SeloPedido({ pedidoId, total }: { pedidoId: string; total: number }) {
  const r = useResumoPedido(pedidoId, total);
  if (!r) return null;
  return <SeloPagamento selo={r.selo} className="text-[11px] px-2 py-0.5" />;
}

export function SaldoPedido({ pedidoId, total }: { pedidoId: string; total: number }) {
  const r = useResumoPedido(pedidoId, total);
  if (!r) return null;
  return (
    <div className="mt-1.5 rounded-sm bg-muted/60 px-2.5 py-2 flex flex-col gap-1">
      <div className="flex justify-between text-[13px]">
        <span className="text-muted-foreground">Já pago do pedido</span>
        <span className="font-semibold">{formatarMoeda(r.jaPago)}</span>
      </div>
      <div className="flex justify-between text-[13px]">
        <span className="text-muted-foreground">Valor aberto do pedido</span>
        <span className="font-semibold text-[#8E1F1F]">{formatarMoeda(r.valorAberto)}</span>
      </div>
      <p className="text-[11px] text-muted-foreground mt-0.5">Pagamento próprio do pedido. Não soma no pagamento da ficha.</p>
    </div>
  );
}
