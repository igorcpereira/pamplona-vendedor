/**
 * Núcleo dos pagamentos da venda (IGO-943): o que o bloco "Pagamento" da ficha
 * e dos pedidos calcula e mostra. Sem React, sem Supabase: testável sozinho.
 *
 * Por que existe: o bloco precisa recalcular o selo, o "Já pago" e o "Valor
 * aberto" a cada lançamento que o vendedor adiciona, ANTES de salvar. O banco
 * só conhece os pagamentos já gravados (`pagamentos_da_venda`), então a mesma
 * regra do selo mora aqui e lá. Se mudar uma, mude a outra:
 * pamplona-db/supabase/migrations/20261130120000_pagamentos.sql.
 *
 * Fluxo:
 *   1. A tela lê os pagamentos salvos (RPC) e guarda os pendentes em estado.
 *   2. `resumirVenda` junta os dois e devolve totais, selo e o que mostrar.
 *   3. `validarLancamento` barra o lançamento antes de ele virar pendente.
 *   4. No "Salvar", os pendentes vão para `pagamentos_lancar` (ver o hook).
 *
 * O que NÃO faz: não decide permissão (o banco decide) nem grava nada.
 */

// `nao_informada` só existe nos pagamentos do lote retroativo da virada
// (IGO-943, 04/12): o banco recusa essa forma em pagamentos_lancar, e por isso
// ela não entra em FORMAS, a lista do formulário.
export type FormaPagamento = 'credito' | 'debito' | 'pix' | 'dinheiro' | 'permuta' | 'nao_informada';
export type SituacaoPagamento = 'ativo' | 'inativo' | 'estornado';
export type NaturezaPagamento = 'garantia' | 'pagamento';
export type Selo = 'aguardando_conferencia' | 'em_aberto' | 'pago_parcial' | 'pago_integral';

export const FORMAS: { valor: FormaPagamento; rotulo: string }[] = [
  { valor: 'credito', rotulo: 'Crédito' },
  { valor: 'debito', rotulo: 'Débito' },
  { valor: 'pix', rotulo: 'PIX' },
  { valor: 'dinheiro', rotulo: 'Dinheiro' },
  { valor: 'permuta', rotulo: 'Permuta' },
];

const ROTULO_FORMA: Record<FormaPagamento, string> = {
  ...(Object.fromEntries(FORMAS.map((f) => [f.valor, f.rotulo])) as Record<FormaPagamento, string>),
  nao_informada: 'Não informada',
};

/** Autor do lote retroativo da virada: o banco grava `registrado_por` nulo só nele. */
export const AUTOR_LOTE_VIRADA = 'Sistema (virada)';

export const ROTULO_SELO: Record<Selo, string> = {
  aguardando_conferencia: 'Aguardando conferência',
  em_aberto: 'Em aberto',
  pago_parcial: 'Pago parcial',
  pago_integral: 'Pago integral',
};

/** Campos que a gestão corrige, como `pagamentos_da_venda` os devolve. */
export interface CamposCorrigiveis {
  forma?: FormaPagamento | null;
  valor?: number | null;
  parcelas?: number | null;
  natureza?: NaturezaPagamento | null;
}

export interface OperacaoGestao {
  operacao: 'corrigido' | 'inativado' | 'estornado';
  feito_em: string;
  feito_por_nome: string | null;
  motivo: string | null;
  antes?: CamposCorrigiveis | null;
  depois?: CamposCorrigiveis | null;
}

/** Pagamento já gravado (vem do banco, com cadeado na tela). */
export interface PagamentoSalvo {
  id: string;
  natureza: NaturezaPagamento;
  forma: FormaPagamento;
  valor: number;
  parcelas: number;
  recebido_em: string;
  situacao: SituacaoPagamento;
  referencia: string | null;
  /** Nulo só no lote retroativo da virada (check pagamentos_autor_ou_lote no banco). */
  registrado_por: string | null;
  registrado_por_nome: string | null;
  ultima_operacao_gestao: OperacaoGestao | null;
  /**
   * Só na leitura do conjunto da ficha (pagamentos_do_conjunto): a venda que
   * recebeu esta parte e o grupo do lançamento dividido (nulo quando o
   * pagamento foi lançado numa venda só).
   */
  venda_tipo?: 'ficha' | 'pedido';
  venda_id?: string;
  grupo_id?: string | null;
}

/** Uma venda do conjunto da ficha, como pagamentos_do_conjunto devolve. */
export interface VendaDoConjunto {
  tipo: 'ficha' | 'pedido';
  id: string;
  criado_em: string;
  total: number;
  recebido: number;
  valor_aberto: number;
  selo: Selo;
}

/** Parte de um lançamento dividido: quanto foi para cada venda. */
export interface ParteDoGrupo {
  venda_tipo: 'ficha' | 'pedido';
  venda_id: string;
  valor: number;
}

/**
 * Um lançamento como o vendedor o fez: as partes de um mesmo grupo viram uma
 * linha só, com o valor somado (Igor, 04/12). A linha leva os dados da
 * primeira parte (forma, data, autor, situação); as partes de um grupo nascem
 * iguais nisso, e inativar e estornar valem para o grupo inteiro no banco.
 */
export interface LancamentoAgrupado {
  chave: string;
  principal: PagamentoSalvo;
  valor: number;
  partes: ParteDoGrupo[];
}

/** Lançamento feito nesta tela e ainda não salvo (pode ser removido). */
export interface PagamentoPendente {
  chave: string;
  natureza: NaturezaPagamento;
  forma: FormaPagamento;
  valor: number;
  parcelas: number;
}

export interface EntradaResumo {
  /** Valor da venda: fichas.valor ou pedidos.valor_total. */
  total: number;
  /** Garantia lida da ficha (OCR). No pedido é sempre 0: lá não há "a conferir". */
  garantiaLida: number;
  salvos: PagamentoSalvo[];
  pendentes: PagamentoPendente[];
  /** Venda de total zero ou vazio marcada como paga (ver vendaPagaSemValor). */
  pagaSemValor?: boolean;
}

export interface ResumoVenda {
  /** Soma do que entra na conta: salvos ativos e pendentes. */
  recebido: number;
  /** O que a tela mostra em "Já pago": recebido mais a garantia ainda a conferir. */
  jaPago: number;
  valorAberto: number;
  selo: Selo;
  aConferir: boolean;
  garantiaConferida: boolean;
  /** Botão de conferência, quando há garantia a conferir. */
  conferir: { rotulo: 'Confirmar Garantia' | 'Confirmar Pagamento'; natureza: NaturezaPagamento } | null;
  /** Lançar Pagamento só aparece com saldo a receber. */
  podeLancar: boolean;
  /** Teto de um lançamento novo: o que falta receber, sem contar a garantia lida. */
  maximoLancamento: number;
}

const centavos = (v: number) => Math.round(v * 100) / 100;

export function resumirVenda({ total, garantiaLida, salvos, pendentes, pagaSemValor = false }: EntradaResumo): ResumoVenda {
  const ativos = salvos.filter((p) => p.situacao === 'ativo');
  const recebido = centavos(
    ativos.reduce((s, p) => s + Number(p.valor), 0) + pendentes.reduce((s, p) => s + p.valor, 0),
  );
  const garantiaConferida =
    ativos.some((p) => p.natureza === 'garantia') || pendentes.some((p) => p.natureza === 'garantia');

  // Mesma regra do banco: garantia lida, nenhuma garantia ativa e venda não
  // quitada. A última condição cobre a ficha cuja garantia já cobria o total e
  // foi confirmada como pagamento ("Confirmar Pagamento").
  const aConferir = garantiaLida > 0 && !garantiaConferida && recebido < total;

  let selo: Selo;
  if (aConferir) selo = 'aguardando_conferencia';
  // Venda paga de total zero (permuta antiga): o lote da virada não lança nada
  // nela, e o banco a mostra paga (pagamentos_da_venda, 04/12). Mesma regra aqui.
  else if (recebido === 0 && total <= 0 && pagaSemValor) selo = 'pago_integral';
  else if (recebido === 0) selo = 'em_aberto';
  else if (recebido < total) selo = 'pago_parcial';
  else selo = 'pago_integral';

  // Enquanto a garantia não é conferida, o "Já pago" já a mostra (design v38):
  // o dinheiro entrou, só falta dizer a forma.
  const jaPago = centavos(recebido + (aConferir ? garantiaLida : 0));
  const valorAberto = centavos(Math.max(total - jaPago, 0));

  const conferir = aConferir
    ? garantiaLida >= total && total > 0
      ? { rotulo: 'Confirmar Pagamento' as const, natureza: 'pagamento' as const }
      : { rotulo: 'Confirmar Garantia' as const, natureza: 'garantia' as const }
    : null;

  return {
    recebido,
    jaPago,
    valorAberto,
    selo,
    aConferir,
    garantiaConferida,
    conferir,
    podeLancar: valorAberto > 0,
    maximoLancamento: centavos(Math.max(total - recebido, 0)),
  };
}

/**
 * Teto de um lançamento. Na conferência da garantia, o que falta receber
 * inclui a própria garantia; no "Lançar Pagamento", não: lançar 450 numa
 * ficha de 450 com 150 de garantia ainda a conferir contaria a garantia duas
 * vezes.
 */
export function tetoDoLancamento(r: ResumoVenda, modo: 'conferir' | 'lancar'): number {
  return modo === 'conferir' ? r.maximoLancamento : r.valorAberto;
}

/** "1.234,56", "200,00", "200.5" e "R$ 80" viram número; o que não for número vira null. */
export function lerValorBR(texto: string): number | null {
  const limpo = texto.replace(/[R$\s]/g, '');
  if (!limpo) return null;
  const normalizado = limpo.includes(',') ? limpo.replace(/\./g, '').replace(',', '.') : limpo;
  if (!/^\d+(\.\d+)?$/.test(normalizado)) return null;
  return centavos(Number(normalizado));
}

export function valorParaCampo(v: number): string {
  return v.toFixed(2).replace('.', ',');
}

/**
 * Barra o lançamento antes de ele virar pendente. O banco revalida tudo; isto é
 * para o vendedor saber o erro na hora, e não no "Salvar".
 *
 * O teto (`maximoLancamento`) não existe no banco: lá a gestão pode lançar o que
 * quiser. Aqui ele protege o vendedor de um zero a mais, porque pagamento salvo
 * ele não corrige.
 */
export function validarLancamento(
  l: { forma: FormaPagamento | null; valor: number | null; parcelas: number },
  maximoLancamento: number,
): string | null {
  if (!l.forma) return 'Escolha a forma de pagamento.';
  if (l.valor == null || l.valor <= 0) return 'Informe um valor maior que zero.';
  if (maximoLancamento <= 0) return 'Informe o valor total antes de lançar pagamento.';
  if (l.valor > maximoLancamento) {
    return `O valor passa do que falta receber (${formatarMoeda(maximoLancamento)}).`;
  }
  if (l.parcelas < 1 || l.parcelas > 12) return 'Parcelas vão de 1 a 12.';
  if (l.parcelas > 1 && l.forma !== 'credito') return 'Só o crédito é parcelado.';
  return null;
}

export function formatarMoeda(v: number): string {
  // Intl usa espaço não separável depois do R$; normalizar deixa o texto
  // comparável em teste e igual ao resto da tela.
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/\u00a0/g, ' ');
}

/**
 * O banco diz se a venda está marcada como paga só pelo selo: com total <= 0,
 * pagamentos_da_venda devolve pago_integral quando `pago` é verdadeiro. A tela
 * não tem o `pago` em todos os lugares, e o selo do banco já é a regra.
 */
export function vendaPagaSemValor(d: { selo: Selo; total_venda: number } | null | undefined): boolean {
  return !!d && d.selo === 'pago_integral' && Number(d.total_venda) <= 0;
}

/**
 * Junta as partes de cada grupo, mantendo a ordem de lançamento. Pagamento sem
 * grupo fica sozinho. Só junta partes na mesma situação: se o banco um dia
 * tiver um grupo com partes em situações diferentes, cada situação aparece na
 * sua lista, em vez de esconder uma parte ativa dentro de uma estornada.
 */
export function agruparPagamentos(salvos: PagamentoSalvo[]): LancamentoAgrupado[] {
  const saida: LancamentoAgrupado[] = [];
  const porChave = new Map<string, LancamentoAgrupado>();
  for (const p of salvos) {
    const chave = p.grupo_id ? `${p.grupo_id}:${p.situacao}` : p.id;
    const parte: ParteDoGrupo | null = p.venda_tipo && p.venda_id
      ? { venda_tipo: p.venda_tipo, venda_id: p.venda_id, valor: Number(p.valor) }
      : null;
    const existente = porChave.get(chave);
    if (existente) {
      existente.valor = centavos(existente.valor + Number(p.valor));
      if (parte) existente.partes.push(parte);
      continue;
    }
    const novo: LancamentoAgrupado = { chave, principal: p, valor: Number(p.valor), partes: parte ? [parte] : [] };
    porChave.set(chave, novo);
    saida.push(novo);
  }
  return saida;
}

/**
 * Rótulo de cada venda do conjunto: "Ficha" e "Pedido 1", "Pedido 2"... na
 * ordem em que o banco divide (do pedido mais antigo para o mais novo).
 */
export function rotulosDasVendas(vendas: Pick<VendaDoConjunto, 'tipo' | 'id'>[]): Map<string, string> {
  const m = new Map<string, string>();
  let n = 0;
  for (const v of vendas) m.set(v.id, v.tipo === 'ficha' ? 'Ficha' : `Pedido ${++n}`);
  return m;
}

export function rotuloForma(f: FormaPagamento | null | undefined): string {
  return (f && ROTULO_FORMA[f]) ?? String(f ?? '');
}

/** "Crédito em 3x" para o crédito parcelado; nada para o resto. */
export function detalheParcelas(forma: FormaPagamento, parcelas: number): string | null {
  if (forma !== 'credito') return null;
  return parcelas > 1 ? `Crédito em ${parcelas}x` : 'Crédito à vista';
}

/** "2026-11-20" (date do banco) ou um timestamptz viram "20/11/2026" no fuso de São Paulo. */
export function formatarData(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [a, m, d] = iso.split('-');
    return `${d}/${m}/${a}`;
  }
  return new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

/**
 * Quem lançou um pagamento salvo. Autor nulo é o lote da virada; autor sem nome
 * é um perfil sem nome (ou removido), e aí vale o texto genérico de sempre.
 */
export function autorPagamento(p: Pick<PagamentoSalvo, 'registrado_por' | 'registrado_por_nome'>): string | null {
  return p.registrado_por === null ? AUTOR_LOTE_VIRADA : p.registrado_por_nome;
}

export function linhaLancamento(dataIso: string, nome: string | null | undefined): string {
  return `${formatarData(dataIso)} · lançado por ${nome || 'alguém da equipe'}`;
}

const VERBO: Record<OperacaoGestao['operacao'], string> = {
  corrigido: 'Corrigido',
  inativado: 'Inativado',
  estornado: 'Estornado',
};

/** Caixa do histórico resumido: título, o que mudou (só na correção) e motivo. */
export function textoOperacaoGestao(op: OperacaoGestao): { titulo: string; mudancas: string[]; motivo: string | null } {
  const titulo = `${VERBO[op.operacao]} por ${op.feito_por_nome || 'a gestão'} em ${formatarData(op.feito_em)}`;
  const mudancas: string[] = [];
  if (op.operacao === 'corrigido' && op.antes && op.depois) {
    const a = op.antes;
    const d = op.depois;
    if (a.forma !== d.forma) mudancas.push(`Forma: de ${rotuloForma(a.forma)} para ${rotuloForma(d.forma)}`);
    if (Number(a.valor) !== Number(d.valor)) {
      mudancas.push(`Valor: de ${formatarMoeda(Number(a.valor))} para ${formatarMoeda(Number(d.valor))}`);
    }
    if (Number(a.parcelas) !== Number(d.parcelas)) mudancas.push(`Parcelas: de ${a.parcelas}x para ${d.parcelas}x`);
    if (a.natureza !== d.natureza) {
      const n = (x: CamposCorrigiveis['natureza']) => (x === 'garantia' ? 'garantia' : 'pagamento');
      mudancas.push(`Tipo: de ${n(a.natureza)} para ${n(d.natureza)}`);
    }
  }
  return { titulo, mudancas, motivo: op.motivo ? `Motivo: ${op.motivo}` : null };
}
