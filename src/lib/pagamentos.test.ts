import { describe, it, expect } from "vitest";
import {
  resumirVenda,
  validarLancamento,
  tetoDoLancamento,
  lerValorBR,
  textoOperacaoGestao,
  detalheParcelas,
  formatarData,
  rotuloForma,
  linhaLancamento,
  autorPagamento,
  vendaPagaSemValor,
  agruparPagamentos,
  rotulosDasVendas,
  FORMAS,
  type PagamentoSalvo,
  type PagamentoPendente,
} from "./pagamentos";

/**
 * O selo e o "Valor aberto" são o que o vendedor olha para saber se pode
 * entregar a roupa. Errar aqui é mandar cobrar quem já pagou, ou deixar sair
 * sem pagar. A regra do selo também existe no banco (pagamentos_da_venda):
 * estes casos são os mesmos do roteiro pgTAP do pamplona-db.
 */

const salvo = (p: Partial<PagamentoSalvo>): PagamentoSalvo => ({
  id: p.id ?? "x",
  natureza: "pagamento",
  forma: "pix",
  valor: 0,
  parcelas: 1,
  recebido_em: "2026-11-30",
  situacao: "ativo",
  referencia: null,
  registrado_por: "u-a",
  registrado_por_nome: "Vendedor A",
  ultima_operacao_gestao: null,
  ...p,
});

const pendente = (p: Partial<PagamentoPendente>): PagamentoPendente => ({
  chave: "k",
  natureza: "pagamento",
  forma: "pix",
  valor: 0,
  parcelas: 1,
  ...p,
});

describe("resumirVenda", () => {
  it("o exemplo do Igor: 1.000 com 500 + 300 + 200, estornado o de 300", () => {
    const r = resumirVenda({
      total: 1000,
      garantiaLida: 0,
      salvos: [
        salvo({ forma: "dinheiro", valor: 500 }),
        salvo({ forma: "credito", valor: 300, parcelas: 3, situacao: "estornado" }),
        salvo({ forma: "debito", valor: 200 }),
      ],
      pendentes: [],
    });
    expect(r.selo).toBe("pago_parcial");
    expect(r.jaPago).toBe(700);
    expect(r.valorAberto).toBe(300);
    expect(r.podeLancar).toBe(true);
  });

  it("inativo também sai da soma", () => {
    const r = resumirVenda({
      total: 100, garantiaLida: 0, pendentes: [],
      salvos: [salvo({ valor: 100, situacao: "inativo" })],
    });
    expect(r.selo).toBe("em_aberto");
    expect(r.valorAberto).toBe(100);
  });

  it("pendente conta antes de salvar e quita a venda", () => {
    const r = resumirVenda({
      total: 450, garantiaLida: 0,
      salvos: [salvo({ valor: 150 })],
      pendentes: [pendente({ valor: 300 })],
    });
    expect(r.selo).toBe("pago_integral");
    expect(r.valorAberto).toBe(0);
    expect(r.podeLancar).toBe(false);
  });

  it("garantia lida sem conferência: aguardando, e o Já pago já a mostra", () => {
    const r = resumirVenda({ total: 450, garantiaLida: 150, salvos: [], pendentes: [] });
    expect(r.selo).toBe("aguardando_conferencia");
    expect(r.aConferir).toBe(true);
    expect(r.recebido).toBe(0);
    expect(r.jaPago).toBe(150);
    expect(r.valorAberto).toBe(300);
    expect(r.conferir).toEqual({ rotulo: "Confirmar Garantia", natureza: "garantia" });
    // na conferência o teto conta a garantia; no "Lançar", não
    expect(tetoDoLancamento(r, "conferir")).toBe(450);
    expect(tetoDoLancamento(r, "lancar")).toBe(300);
  });

  it("garantia confirmada sai de 'a conferir' e o Já pago não dobra", () => {
    const r = resumirVenda({
      total: 450, garantiaLida: 150, salvos: [],
      pendentes: [pendente({ natureza: "garantia", valor: 150 })],
    });
    expect(r.selo).toBe("pago_parcial");
    expect(r.jaPago).toBe(150);
    expect(r.conferir).toBeNull();
  });

  it("garantia que cobre o total vira 'Confirmar Pagamento'", () => {
    const r = resumirVenda({ total: 300, garantiaLida: 300, salvos: [], pendentes: [] });
    expect(r.conferir).toEqual({ rotulo: "Confirmar Pagamento", natureza: "pagamento" });
    const depois = resumirVenda({
      total: 300, garantiaLida: 300, salvos: [salvo({ valor: 300 })], pendentes: [],
    });
    // quitada por "pagamento", não fica aguardando para sempre
    expect(depois.selo).toBe("pago_integral");
    expect(depois.aConferir).toBe(false);
  });

  it("garantia estornada volta a ficar a conferir", () => {
    const r = resumirVenda({
      total: 500, garantiaLida: 200, pendentes: [],
      salvos: [salvo({ natureza: "garantia", valor: 200, situacao: "estornado" })],
    });
    expect(r.selo).toBe("aguardando_conferencia");
  });

  it("venda sem valor e sem pagamento fica em aberto", () => {
    const r = resumirVenda({ total: 0, garantiaLida: 0, salvos: [], pendentes: [] });
    expect(r.selo).toBe("em_aberto");
    expect(r.podeLancar).toBe(false);
    expect(r.maximoLancamento).toBe(0);
  });

  it("soma sem erro de ponto flutuante", () => {
    const r = resumirVenda({
      total: 0.3, garantiaLida: 0, salvos: [],
      pendentes: [pendente({ valor: 0.1 }), pendente({ valor: 0.2 })],
    });
    expect(r.recebido).toBe(0.3);
    expect(r.selo).toBe("pago_integral");
  });
});

describe("validarLancamento", () => {
  it("aceita o válido", () => {
    expect(validarLancamento({ forma: "credito", valor: 300, parcelas: 3 }, 300)).toBeNull();
  });
  it("barra forma vazia, valor zero e parcela fora do crédito", () => {
    expect(validarLancamento({ forma: null, valor: 10, parcelas: 1 }, 100)).toMatch(/forma/);
    expect(validarLancamento({ forma: "pix", valor: 0, parcelas: 1 }, 100)).toMatch(/maior que zero/);
    expect(validarLancamento({ forma: "debito", valor: 10, parcelas: 2 }, 100)).toMatch(/crédito/);
    expect(validarLancamento({ forma: "credito", valor: 10, parcelas: 13 }, 100)).toMatch(/1 a 12/);
  });
  it("barra o que passa do que falta receber, e a venda sem total", () => {
    expect(validarLancamento({ forma: "pix", valor: 301, parcelas: 1 }, 300)).toMatch(/passa/);
    expect(validarLancamento({ forma: "pix", valor: 10, parcelas: 1 }, 0)).toMatch(/valor total/);
  });
});

describe("lerValorBR", () => {
  it("lê os formatos que o vendedor digita", () => {
    expect(lerValorBR("1.234,56")).toBe(1234.56);
    expect(lerValorBR("200,00")).toBe(200);
    expect(lerValorBR("200.5")).toBe(200.5);
    expect(lerValorBR("R$ 80")).toBe(80);
  });
  it("devolve null para o que não é número", () => {
    expect(lerValorBR("")).toBeNull();
    expect(lerValorBR("abc")).toBeNull();
    expect(lerValorBR("1,2,3")).toBeNull();
  });
});

describe("histórico resumido", () => {
  it("correção mostra o que mudou, como no design", () => {
    const t = textoOperacaoGestao({
      operacao: "corrigido",
      feito_em: "2026-11-28T15:00:00Z",
      feito_por_nome: "Ana Souza",
      motivo: "o comprovante da máquina é de R$ 200,00.",
      antes: { forma: "debito", valor: 250, parcelas: 1, natureza: "pagamento" },
      depois: { forma: "debito", valor: 200, parcelas: 1, natureza: "pagamento" },
    });
    expect(t.titulo).toBe("Corrigido por Ana Souza em 28/11/2026");
    expect(t.mudancas).toEqual(["Valor: de R$ 250,00 para R$ 200,00"]);
    expect(t.motivo).toBe("Motivo: o comprovante da máquina é de R$ 200,00.");
  });
  it("estorno não lista mudança", () => {
    const t = textoOperacaoGestao({
      operacao: "estornado", feito_em: "2026-11-29T12:00:00Z", feito_por_nome: "Ana Souza", motivo: "desistiu",
    });
    expect(t.titulo).toBe("Estornado por Ana Souza em 29/11/2026");
    expect(t.mudancas).toEqual([]);
  });
  it("data do banco sem fuso e timestamp perto da meia-noite em São Paulo", () => {
    expect(formatarData("2026-11-20")).toBe("20/11/2026");
    // 01:30 UTC do dia 21 ainda é dia 20 em São Paulo
    expect(formatarData("2026-11-21T01:30:00Z")).toBe("20/11/2026");
  });
  it("parcelas só no crédito", () => {
    expect(detalheParcelas("credito", 3)).toBe("Crédito em 3x");
    expect(detalheParcelas("credito", 1)).toBe("Crédito à vista");
    expect(detalheParcelas("pix", 1)).toBeNull();
  });
});

describe("lote retroativo da virada (IGO-943, 04/12)", () => {
  it("forma nao_informada tem rótulo, mas não entra no formulário", () => {
    expect(rotuloForma("nao_informada")).toBe("Não informada");
    expect(rotuloForma("pix")).toBe("PIX");
    expect(FORMAS.map((f) => f.valor)).not.toContain("nao_informada");
  });

  it("autor nulo é o Sistema (virada); autor sem nome segue genérico", () => {
    const lote = salvo({ registrado_por: null, registrado_por_nome: null });
    expect(linhaLancamento("2026-11-14", autorPagamento(lote))).toBe("14/11/2026 · lançado por Sistema (virada)");
    const semNome = salvo({ registrado_por: "u-x", registrado_por_nome: null });
    expect(linhaLancamento("2026-11-14", autorPagamento(semNome))).toBe("14/11/2026 · lançado por alguém da equipe");
    expect(autorPagamento(salvo({}))).toBe("Vendedor A");
  });

  it("venda paga de total zero: pago integral, como no banco", () => {
    const pagaSemValor = vendaPagaSemValor({ selo: "pago_integral", total_venda: 0 });
    expect(pagaSemValor).toBe(true);
    expect(resumirVenda({ total: 0, garantiaLida: 0, salvos: [], pendentes: [], pagaSemValor }).selo).toBe("pago_integral");
  });

  it("venda não paga de total zero continua em aberto", () => {
    const pagaSemValor = vendaPagaSemValor({ selo: "em_aberto", total_venda: 0 });
    expect(pagaSemValor).toBe(false);
    expect(resumirVenda({ total: 0, garantiaLida: 0, salvos: [], pendentes: [], pagaSemValor }).selo).toBe("em_aberto");
  });

  it("selo pago integral com total positivo não liga a regra do total zero", () => {
    expect(vendaPagaSemValor({ selo: "pago_integral", total_venda: 500 })).toBe(false);
    expect(vendaPagaSemValor(undefined)).toBe(false);
  });
});

describe("pagamento único da ficha com pedidos (IGO-943, 04/12)", () => {
  // O banco divide 1.400 em ficha 1.000, pedido 300 e pedido 100, as três
  // partes com o mesmo grupo (mesmo caso do pgTAP pagamentos_conjunto_test).
  const partes = [
    salvo({ id: "a", valor: 1000, grupo_id: "g1", venda_tipo: "ficha", venda_id: "f1", forma: "credito", parcelas: 3 }),
    salvo({ id: "b", valor: 300, grupo_id: "g1", venda_tipo: "pedido", venda_id: "p1", forma: "credito", parcelas: 3 }),
    salvo({ id: "c", valor: 100.1, grupo_id: "g1", venda_tipo: "pedido", venda_id: "p2", forma: "credito", parcelas: 3 }),
  ];

  it("as partes de um grupo viram uma linha com o valor somado e a divisão", () => {
    const [linha, ...resto] = agruparPagamentos(partes);
    expect(resto).toHaveLength(0);
    expect(linha.valor).toBe(1400.1);
    expect(linha.principal.id).toBe("a");
    expect(linha.partes.map((p) => [p.venda_id, p.valor])).toEqual([["f1", 1000], ["p1", 300], ["p2", 100.1]]);
  });

  it("pagamento sem grupo (lançado no modal do pedido) fica sozinho", () => {
    const solto = salvo({ id: "d", valor: 50, venda_tipo: "pedido", venda_id: "p1" });
    const linhas = agruparPagamentos([...partes, solto]);
    expect(linhas).toHaveLength(2);
    expect(linhas[1]).toMatchObject({ chave: "d", valor: 50 });
  });

  it("grupos diferentes não se misturam, e a ordem de chegada se mantém", () => {
    const outro = salvo({ id: "e", valor: 20, grupo_id: "g2", venda_tipo: "ficha", venda_id: "f1" });
    expect(agruparPagamentos([outro, ...partes]).map((l) => l.chave)).toEqual(["g2:ativo", "g1:ativo"]);
  });

  it("rótulos: a ficha é Ficha e os pedidos são numerados na ordem", () => {
    const r = rotulosDasVendas([
      { tipo: "ficha", id: "f1" },
      { tipo: "pedido", id: "p1" },
      { tipo: "pedido", id: "p2" },
    ]);
    expect([r.get("f1"), r.get("p1"), r.get("p2")]).toEqual(["Ficha", "Pedido 1", "Pedido 2"]);
  });
});
