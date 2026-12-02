import { describe, it, expect } from "vitest";
import { mensagemErroExclusaoFicha, podeEditarFicha, podeExcluirFicha, rotuloBotaoFicha } from "./utils";

const A = "00000000-0000-0000-0000-00000000aaaa";
const B = "00000000-0000-0000-0000-00000000bbbb";

describe("podeEditarFicha (requisito a)", () => {
  it("vendedor edita a PRÓPRIA ficha", () => {
    expect(podeEditarFicha("vendedor", A, A)).toBe(true);
  });

  it("vendedor NÃO edita a ficha de outro vendedor", () => {
    expect(podeEditarFicha("vendedor", A, B)).toBe(false);
  });

  it("gestor e master editam qualquer ficha", () => {
    expect(podeEditarFicha("gestor", A, B)).toBe(true);
    expect(podeEditarFicha("master", A, B)).toBe(true);
  });
  // Decisão do Igor em 01/09/2026: administrativo não edita ficha JÁ LANÇADA.
  // Antes ele passava para qualquer uma, porque a regra era denylist de
  // "vendedor" (IGO-153). O default de `jaLancada` é true, então a chamada de
  // 3 argumentos continua significando "ficha lançada".
  it("administrativo NÃO edita a ficha de outro", () => {
    expect(podeEditarFicha("administrativo", A, B)).toBe(false);
  });

  it("administrativo edita a ficha que ele mesmo lançou", () => {
    expect(podeEditarFicha("administrativo", A, A)).toBe(true);
  });

  // Conserto de 21/09/2026: lançar ficha em nome de outro vendedor é a função
  // do administrativo, e é um UPDATE onde userId !== fichaVendedorId. A regra
  // de 01/09 matou o recurso junto; o recorte por status devolve só ele.
  it("administrativo lança ficha em nome de outro vendedor (ainda não lançada)", () => {
    expect(podeEditarFicha("administrativo", A, B, false)).toBe(true);
  });

  it("administrativo NÃO edita ficha de outro depois de lançada", () => {
    expect(podeEditarFicha("administrativo", A, B, true)).toBe(false);
  });

  // O recorte é só do administrativo: vendedor não herda nada dele.
  it("vendedor NÃO edita ficha de outro, mesmo não lançada", () => {
    expect(podeEditarFicha("vendedor", A, B, false)).toBe(false);
  });

  // Papel que não existe mais não ganha passe livre: a allowlist recusa por
  // omissão, ao contrário da denylist antiga.
  it("papel desconhecido não edita ficha de outro", () => {
    expect(podeEditarFicha("admin", A, B)).toBe(false);
    expect(podeEditarFicha("franqueado", A, B)).toBe(false);
    expect(podeEditarFicha("admin", A, B, false)).toBe(false);
  });

  it("sem usuário logado, vendedor não edita", () => {
    expect(podeEditarFicha("vendedor", null, B)).toBe(false);
    expect(podeEditarFicha("vendedor", undefined, undefined)).toBe(false);
  });
});

describe("rotuloBotaoFicha (requisito e)", () => {
  it("primeiro salvamento (não lançada) mostra 'Lançar Ficha'", () => {
    expect(rotuloBotaoFicha(false)).toBe("Lançar Ficha");
  });

  it("do segundo em diante (já lançada) mostra 'Atualizar Ficha'", () => {
    expect(rotuloBotaoFicha(true)).toBe("Atualizar Ficha");
  });
});

describe("podeExcluirFicha (IGO-943: gestão sempre, autor só pendente/erro)", () => {
  it.each(["gestor", "admin", "master"])("%s exclui ficha lançada de qualquer vendedor", (role) => {
    expect(podeExcluirFicha(role, A, B, "ativa")).toBe(true);
  });

  it.each(["pendente", "erro"])("autor exclui a própria ficha %s", (status) => {
    expect(podeExcluirFicha("vendedor", A, A, status)).toBe(true);
  });

  it.each(["ativa", "inativa", "avulso"])("autor NÃO exclui a própria ficha %s", (status) => {
    expect(podeExcluirFicha("vendedor", A, A, status)).toBe(false);
  });

  it("vendedor NÃO exclui a ficha pendente de outro vendedor", () => {
    expect(podeExcluirFicha("vendedor", A, B, "pendente")).toBe(false);
  });

  it("administrativo autor segue a regra do autor", () => {
    expect(podeExcluirFicha("administrativo", A, A, "erro")).toBe(true);
    expect(podeExcluirFicha("administrativo", A, B, "erro")).toBe(false);
  });

  it("sem usuário não exclui", () => {
    expect(podeExcluirFicha("vendedor", null, null, "pendente")).toBe(false);
    expect(podeExcluirFicha(undefined, undefined, A, "pendente")).toBe(false);
  });
});

describe("mensagemErroExclusaoFicha", () => {
  it("recusa por pagamento ativo mostra o texto do banco", () => {
    const message = "Esta venda tem pagamento ativo. Estorne ou inative os pagamentos antes de excluir.";
    expect(mensagemErroExclusaoFicha({ code: "23503", message })).toBe(message);
  });

  it("recusa por permissão vira frase curta", () => {
    expect(mensagemErroExclusaoFicha({ code: "42501", message: "Sem permissão para excluir fichas (requer gestor ou acima)." }))
      .toBe("Ficha lançada só a gestão exclui.");
  });

  it("sem erro conhecido pede para tentar de novo", () => {
    expect(mensagemErroExclusaoFicha(null)).toBe("Tente novamente.");
  });
});
