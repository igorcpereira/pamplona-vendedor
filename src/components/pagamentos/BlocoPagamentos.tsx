/**
 * Bloco "Pagamento" da venda (IGO-943, design v38): o mesmo componente na
 * ficha (EditarFichaV3), no pedido da ficha (PedidoModal) e no pedido avulso
 * (PedidoAvulsoModal).
 *
 * Na ficha com pedidos (04/12), o bloco mostra o conjunto: o total soma a
 * ficha e os pedidos ativos (`vendas` traz o detalhe), a lista traz os
 * pagamentos de todas as vendas, e as partes de um lançamento dividido viram
 * uma linha só, com a divisão embaixo.
 *
 * É controlado: quem usa guarda os pendentes e decide quando gravá-los (no
 * "Salvar" da tela, depois do salvar de sempre). O bloco só mostra o que está
 * salvo, recalcula selo e saldos com os pendentes (núcleo em lib/pagamentos) e
 * monta novos pendentes.
 *
 * O que NÃO faz:
 *   - não grava nada: pagamento só vai ao banco pelo "Salvar" da tela;
 *   - não deixa remover pagamento salvo: ele aparece com cadeado. Corrigir,
 *     inativar e estornar são da gestão, pelo CRM.
 */
import { useState } from 'react';
import { Ban, Check, CreditCard, Lock, Pencil, Undo2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import {
  FORMAS,
  ROTULO_SELO,
  agruparPagamentos,
  detalheParcelas,
  formatarMoeda,
  lerValorBR,
  linhaLancamento,
  autorPagamento,
  resumirVenda,
  rotuloForma,
  tetoDoLancamento,
  textoOperacaoGestao,
  validarLancamento,
  valorParaCampo,
  type FormaPagamento,
  type LancamentoAgrupado,
  type NaturezaPagamento,
  type PagamentoPendente,
  type PagamentoSalvo,
  type Selo,
} from '@/lib/pagamentos';

const COR_SELO: Record<Selo, string> = {
  aguardando_conferencia: 'bg-[#F7DFA8] text-[#7A4B00]',
  em_aberto: 'bg-[#F6E3E1] text-[#8E1F1F]',
  pago_parcial: 'bg-[#F5E9CF] text-[#7A5A1E]',
  pago_integral: 'bg-[#E2EEE4] text-[#2F5E3A]',
};

export function SeloPagamento({ selo, className }: { selo: Selo; className?: string }) {
  return (
    <span className={cn('text-xs font-semibold px-2.5 py-1 rounded-full whitespace-nowrap', COR_SELO[selo], className)}>
      {ROTULO_SELO[selo]}
    </span>
  );
}

interface Props {
  titulo: string;
  rotuloTotal: string;
  total: number;
  /** Pedido novo: o total é digitado aqui. Sem isto, o total aparece travado. */
  totalEditavel?: { valor: string; onChange: (v: string) => void };
  /** Garantia lida da ficha. Pedido: sempre 0. */
  garantiaLida?: number;
  salvos: PagamentoSalvo[];
  pendentes: PagamentoPendente[];
  /** Venda de total zero marcada como paga: vendaPagaSemValor(dados do banco). */
  pagaSemValor?: boolean;
  onPendentesChange: (p: PagamentoPendente[]) => void;
  /** Nome de quem está lançando, para a linha "lançado por" dos pendentes. */
  nomeUsuario: string | null | undefined;
  carregando?: boolean;
  erroLeitura?: string | null;
  desabilitado?: boolean;
  /** Ação extra no pé do bloco (ex.: "Salvar pagamentos" na ficha de outro vendedor). */
  rodape?: React.ReactNode;
  /** Ficha com pedidos: o detalhe do total, uma linha por venda. */
  vendas?: { rotulo: string; total: number }[];
  /** Rótulo da venda de cada parte de um lançamento dividido, pelo id da venda. */
  rotulosVenda?: Map<string, string>;
}

type Modo = 'conferir' | 'lancar';

const hojeIso = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

export default function BlocoPagamentos({
  titulo,
  rotuloTotal,
  total,
  totalEditavel,
  garantiaLida = 0,
  salvos,
  pendentes,
  pagaSemValor,
  onPendentesChange,
  nomeUsuario,
  carregando,
  erroLeitura,
  desabilitado,
  rodape,
  vendas,
  rotulosVenda,
}: Props) {
  const resumo = resumirVenda({ total, garantiaLida, salvos, pendentes, pagaSemValor });

  const [modo, setModo] = useState<Modo | null>(null);
  const [forma, setForma] = useState<FormaPagamento>('credito');
  const [parcelas, setParcelas] = useState(1);
  const [valorTexto, setValorTexto] = useState('');
  const [erro, setErro] = useState<string | null>(null);

  const abrir = (m: Modo) => {
    if (modo === m) { setModo(null); return; }
    setModo(m);
    setErro(null);
    setParcelas(1);
    // Conferência sugere a garantia lida; lançamento, o valor aberto.
    setValorTexto(valorParaCampo(m === 'conferir' ? garantiaLida : resumo.valorAberto));
  };

  const confirmar = () => {
    const valor = lerValorBR(valorTexto);
    const p = forma === 'credito' ? parcelas : 1;
    const msg = validarLancamento({ forma, valor, parcelas: p }, tetoDoLancamento(resumo, modo ?? 'lancar'));
    if (msg) { setErro(msg); return; }
    const natureza: NaturezaPagamento =
      modo === 'conferir' && resumo.conferir ? resumo.conferir.natureza : 'pagamento';
    onPendentesChange([
      ...pendentes,
      { chave: `${Date.now()}-${pendentes.length}`, natureza, forma, valor: valor as number, parcelas: p },
    ]);
    setModo(null);
    setErro(null);
  };

  const ativos = agruparPagamentos(salvos.filter((s) => s.situacao === 'ativo'));
  const foraDaSoma = agruparPagamentos(salvos.filter((s) => s.situacao !== 'ativo'));

  const formulario = (
    <div className="space-y-2.5 px-3.5 py-3">
      <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Forma de pagamento">
        {FORMAS.map((f) => (
          <button
            key={f.valor}
            type="button"
            aria-pressed={forma === f.valor}
            onClick={() => setForma(f.valor)}
            className={cn(
              'h-10 px-1 rounded-sm border text-sm',
              forma === f.valor
                ? 'border-[#C3A05D] bg-[#E9D5AE] text-[#5E4720] font-medium'
                : 'border-border bg-background',
            )}
          >
            {f.rotulo}
          </button>
        ))}
      </div>
      {forma === 'credito' && (
        <Select value={String(parcelas)} onValueChange={(v) => setParcelas(Number(v))}>
          <SelectTrigger aria-label="Número de vezes" className="h-11">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
              <SelectItem key={n} value={String(n)}>{n === 1 ? '1x (à vista)' : `${n}x`}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <div className="flex gap-1.5">
        <label className="flex-1 min-w-0 h-11 border border-border rounded-sm bg-background px-2.5 flex items-center gap-1.5 text-sm text-muted-foreground">
          R$
          <input
            aria-label="Valor pago"
            inputMode="decimal"
            value={valorTexto}
            onChange={(e) => { setValorTexto(e.target.value); setErro(null); }}
            className="flex-1 min-w-0 bg-transparent outline-none text-[15px] font-semibold text-foreground"
          />
        </label>
        <Button type="button" variant="outline" size="icon" className="h-11 w-11" aria-label="Cancelar" onClick={() => setModo(null)}>
          <X className="h-4 w-4" />
        </Button>
        <Button type="button" variant="success" size="icon" className="h-11 w-11" aria-label="Confirmar" onClick={confirmar}>
          <Check className="h-4 w-4" />
        </Button>
      </div>
      {erro && <p className="text-xs text-destructive" role="alert">{erro}</p>}
    </div>
  );

  return (
    <div className="space-y-3">
      <h3 className="text-base font-semibold">{titulo}</h3>
      <section className="border border-border rounded-sm bg-card flex flex-col">
        <div className="px-3.5 pt-3.5 pb-3 flex items-center justify-between gap-3 border-b border-border/60">
          {totalEditavel ? (
            <label className="flex flex-col gap-1 text-xs text-muted-foreground min-w-0">
              {rotuloTotal}
              <span className="h-10 w-44 border border-border rounded-sm bg-background px-2.5 flex items-center gap-1.5 text-sm">
                R$
                <input
                  aria-label={rotuloTotal}
                  inputMode="decimal"
                  value={totalEditavel.valor}
                  onChange={(e) => totalEditavel.onChange(e.target.value)}
                  disabled={desabilitado}
                  className="flex-1 min-w-0 bg-transparent outline-none text-lg font-semibold text-foreground"
                />
              </span>
            </label>
          ) : (
            <div className="flex flex-col gap-0.5">
              <p className="text-xs text-muted-foreground flex items-center gap-1">
                {rotuloTotal} <Lock className="h-3 w-3" aria-hidden="true" />
              </p>
              <p className="text-xl font-semibold">{formatarMoeda(total)}</p>
              {vendas && vendas.length > 1 && (
                <ul className="mt-0.5 text-[11px] text-muted-foreground" aria-label="Detalhe do total">
                  {vendas.map((v) => (
                    <li key={v.rotulo}>{v.rotulo}: {formatarMoeda(v.total)}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <SeloPagamento selo={resumo.selo} />
        </div>

        {carregando ? (
          <p className="px-3.5 py-3 text-sm text-muted-foreground">Carregando pagamentos...</p>
        ) : erroLeitura ? (
          <p className="px-3.5 py-3 text-sm text-destructive">Não foi possível ler os pagamentos: {erroLeitura}</p>
        ) : (
          <>
            {modo === 'conferir' ? formulario : (
              <div className={cn(
                'px-3.5 py-3 flex items-center justify-between gap-3 border-b border-border/60',
                // Fundo claro fixo do design: o texto também é fixo, senão some no tema escuro.
                resumo.aConferir && 'bg-[#FBF1DA] shadow-[inset_3px_0_0_#D9A635] text-[#2A2622]',
              )}>
                <div className="flex flex-col gap-0.5">
                  <p className={cn('text-xs flex items-center gap-1.5 whitespace-nowrap', resumo.aConferir ? 'text-[#6E6A64]' : 'text-muted-foreground')}>
                    Já pago
                    {resumo.aConferir && <span className="text-[10px] font-bold uppercase tracking-wide text-[#7A4B00] bg-[#F7DFA8] px-1.5 py-0.5 rounded-sm">A conferir</span>}
                    {!resumo.aConferir && resumo.garantiaConferida && <span className="text-[10px] font-bold uppercase tracking-wide text-[#2F5E3A] bg-[#E2EEE4] px-1.5 py-0.5 rounded-sm">Garantia</span>}
                  </p>
                  <p className="text-[17px] font-semibold">{formatarMoeda(resumo.jaPago)}</p>
                </div>
                {resumo.conferir && modo === null && !desabilitado && (
                  <Button type="button" className="h-11" onClick={() => abrir('conferir')}>
                    <Check className="h-4 w-4 mr-1.5" />{resumo.conferir.rotulo}
                  </Button>
                )}
              </div>
            )}

            {modo === 'lancar' ? formulario : modo === null ? (
              <div className="px-3.5 py-3 flex items-center justify-between gap-3">
                <div className="flex flex-col gap-0.5">
                  <p className="text-xs text-muted-foreground">Valor aberto</p>
                  <p className={cn('text-[17px] font-semibold', resumo.valorAberto > 0 ? 'text-[#8E1F1F]' : 'text-[#2F5E3A]')}>
                    {formatarMoeda(resumo.valorAberto)}
                  </p>
                </div>
                {resumo.podeLancar && !desabilitado && (
                  <Button type="button" className="h-11" onClick={() => abrir('lancar')}>
                    <CreditCard className="h-4 w-4 mr-1.5" />Lançar Pagamento
                  </Button>
                )}
              </div>
            ) : null}

            {(ativos.length > 0 || pendentes.length > 0) && (
              <div className="border-t border-border/60 px-3.5 pt-2.5 pb-1">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-1">Formas lançadas</p>
                {ativos.map((g) => <LinhaSalvo key={g.chave} g={g} rotulosVenda={rotulosVenda} />)}
                {pendentes.map((p) => (
                  <article key={p.chave} className="py-2.5 flex items-start justify-between gap-2 border-b border-border/60 last:border-b-0">
                    <div className="flex flex-col gap-0.5 min-w-0">
                      <span className="text-sm">
                        {rotuloForma(p.forma)}
                        {p.natureza === 'garantia' && <span className="text-muted-foreground"> · garantia conferida</span>}
                      </span>
                      {detalheParcelas(p.forma, p.parcelas) && <span className="text-[11px] text-muted-foreground">{detalheParcelas(p.forma, p.parcelas)}</span>}
                      <span className="text-[11px] text-muted-foreground">{linhaLancamento(hojeIso(), nomeUsuario)} · ainda não salvo</span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <span className="text-sm font-semibold">{formatarMoeda(p.valor)}</span>
                      <Button
                        type="button" variant="ghost" size="icon" className="h-9 w-9"
                        aria-label="Remover lançamento"
                        disabled={desabilitado}
                        onClick={() => onPendentesChange(pendentes.filter((x) => x.chave !== p.chave))}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  </article>
                ))}
              </div>
            )}

            {foraDaSoma.length > 0 && (
              <div className="border-t border-border bg-muted/40 px-3.5 pt-2.5 pb-1">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Fora da soma</p>
                <p className="text-xs text-muted-foreground mt-0.5 mb-1">Não entram no Já pago nem no Valor aberto.</p>
                {foraDaSoma.map((g) => <LinhaSalvo key={g.chave} g={g} rotulosVenda={rotulosVenda} />)}
              </div>
            )}
          </>
        )}
        {rodape && <div className="border-t border-border/60 px-3.5 py-3">{rodape}</div>}
      </section>
    </div>
  );
}

const ETIQUETA: Record<PagamentoSalvo['situacao'], { texto: string; cor: string }> = {
  ativo: { texto: 'Ativo', cor: 'text-[#2F5E3A] bg-[#E2EEE4]' },
  inativo: { texto: 'Inativo', cor: 'text-[#4A4640] bg-[#E2DFD9]' },
  estornado: { texto: 'Estornado', cor: 'text-[#1F4E79] bg-[#DCE7F3]' },
};

const CAIXA_GESTAO = {
  corrigido: { Icone: Pencil, cor: 'bg-[#F0EEEA]' },
  inativado: { Icone: Ban, cor: 'bg-[#E8E6E2]' },
  estornado: { Icone: Undo2, cor: 'bg-[#E6EDF5]' },
};

function LinhaSalvo({ g, rotulosVenda }: { g: LancamentoAgrupado; rotulosVenda?: Map<string, string> }) {
  const p = g.principal;
  const ativo = p.situacao === 'ativo';
  const det = detalheParcelas(p.forma, p.parcelas);
  const op = p.ultima_operacao_gestao;
  const texto = op ? textoOperacaoGestao(op) : null;
  const caixa = op ? CAIXA_GESTAO[op.operacao] : null;
  return (
    <article className="py-2.5 flex flex-col gap-1 border-b border-border/60 last:border-b-0">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className={cn('text-sm', !ativo && 'text-muted-foreground')}>
            {rotuloForma(p.forma)}
            {p.natureza === 'garantia' && <span className="text-muted-foreground"> · garantia</span>}
            {/* No conjunto, o pagamento lançado só num pedido (pelo modal dele) diz de qual. */}
            {g.partes.length === 1 && g.partes[0].venda_tipo === 'pedido' && rotulosVenda && (
              <span className="text-muted-foreground"> · {rotulosVenda.get(g.partes[0].venda_id) ?? 'Pedido'}</span>
            )}
          </span>
          <span className={cn('text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-sm', ETIQUETA[p.situacao].cor)}>
            {ETIQUETA[p.situacao].texto}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className={cn('text-sm', ativo ? 'font-semibold' : 'font-medium text-muted-foreground line-through')}>
            {formatarMoeda(g.valor)}
          </span>
          <Lock className="h-3.5 w-3.5 text-muted-foreground" role="img" aria-label="Pagamento salvo" />
        </div>
      </div>
      {det && <span className="text-[11px] text-muted-foreground">{det}</span>}
      <span className="text-[11px] text-muted-foreground">{linhaLancamento(p.recebido_em, autorPagamento(p))}</span>
      {g.partes.length > 1 && (
        <ul className="mt-0.5 pl-2.5 border-l-2 border-border text-[11px] text-muted-foreground" aria-label="Divisão do pagamento">
          {g.partes.map((pt) => (
            <li key={pt.venda_id} className="flex justify-between gap-2">
              <span>{rotulosVenda?.get(pt.venda_id) ?? (pt.venda_tipo === 'ficha' ? 'Ficha' : 'Pedido')}</span>
              <span className="tabular-nums">{formatarMoeda(pt.valor)}</span>
            </li>
          ))}
        </ul>
      )}
      {texto && caixa && (
        <div className={cn('mt-1 rounded-sm px-2.5 py-2 flex gap-2', caixa.cor)}>
          {/* Fundo claro fixo (design v38) pede texto escuro fixo: com as cores
              do tema, o modo escuro deixava a caixa ilegível. */}
          <caixa.Icone className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[#4A4640]" aria-hidden="true" />
          <div className="flex flex-col gap-0.5 text-xs leading-snug text-[#2A2622]">
            <span className="font-semibold">{texto.titulo}</span>
            {texto.mudancas.map((m) => <span key={m}>{m}</span>)}
            {texto.motivo && <span className="text-[#4A4640]">{texto.motivo}</span>}
          </div>
        </div>
      )}
    </article>
  );
}
