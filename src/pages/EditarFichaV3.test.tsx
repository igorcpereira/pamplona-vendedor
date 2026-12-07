import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// ---------------------------------------------------------------------------
// IDs de teste
// ---------------------------------------------------------------------------
const USER_A = "00000000-0000-0000-0000-00000000aaaa";
const USER_B = "00000000-0000-0000-0000-00000000bbbb";
const FICHA_ID = "00000000-0000-0000-0000-00000000fb01";

// ---------------------------------------------------------------------------
// Estado configurável dos mocks (ajustado por teste antes de renderizar)
// ---------------------------------------------------------------------------
const authState = {
  user: { id: USER_A } as { id: string } | null,
  profile: { unidade_id: 9990 },
  activeUnidade: { role: "vendedor" } as { role: string } | null,
};

let fichaMock: Record<string, unknown> = {};
const rpcMock = vi.fn((_fn: string, _args?: unknown) => Promise.resolve({ data: null as unknown, error: null }));

// ---------------------------------------------------------------------------
// Mocks de módulos
// ---------------------------------------------------------------------------
vi.mock("@/components/Header", () => ({ default: () => null }));
vi.mock("@/components/BottomNav", () => ({ default: () => null }));
vi.mock("@/components/PedidoModal", () => ({ default: () => null }));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => authState,
}));

vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));

vi.mock("@/hooks/useTravaSubmit", () => ({
  useTravaSubmit: () => (fn: () => Promise<void>) => fn(),
}));

vi.mock("@/hooks/useProvasFicha", () => ({
  useProvasFicha: () => ({ data: [] }),
  useAdicionarProva: () => ({ mutateAsync: vi.fn() }),
  useDeletarProva: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("@/hooks/usePedidosFicha", () => ({
  usePedidosFicha: () => ({ data: [] }),
}));

vi.mock("@/hooks/useVendedoresUnidade", () => ({
  useVendedoresUnidade: () => ({ data: [] }),
}));

vi.mock("@/hooks/useLanificios", () => ({
  useLanificios: () => ({ data: [] }),
}));

vi.mock("@/hooks/useOpcoesFicha", () => ({
  useOpcoesFicha: () => ({ data: undefined }),
}));

vi.mock("@/hooks/useTiposItemAvulso", () => ({
  useTiposItemAvulso: () => ({ data: [] }),
}));

const TAG_PADRAO = { id: "00000000-0000-0000-0000-00000000ta91", nome: "cliente vip", padrao: true, ativa: true, cor: "#000" };
vi.mock("@/hooks/useTagsAtivas", () => ({
  useTagsAtivas: () => ({ data: [TAG_PADRAO] }),
}));

// Rastreia inserts por tabela — para afirmar que NÃO houve escrita em
// relacao_cliente_tag no caso do descarte.
const insertCalls: string[] = [];
// Rastreia updates com o payload — para afirmar que campo escondido no bloco
// "Informações adicionais" continua indo no salvar.
const updateCalls: { table: string; payload: Record<string, unknown> }[] = [];

// Chainable mínimo do supabase-js: todo método encadeável retorna o próprio
// objeto; `.single()`/`await` resolvem para o resultado configurado.
function makeChain(table: string, result: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {};
  const ret = () => chain;
  Object.assign(chain, {
    select: ret,
    eq: ret,
    neq: ret,
    order: ret,
    in: ret,
    limit: ret,
    delete: ret,
    update: (payload: Record<string, unknown>) => { updateCalls.push({ table, payload }); return chain; },
    upsert: ret,
    insert: () => { insertCalls.push(table); return chain; },
    single: () => Promise.resolve(result),
    maybeSingle: () => Promise.resolve(result),
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve),
  });
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) =>
      makeChain(
        table,
        table === "fichas"
          ? { data: fichaMock, error: null }
          : { data: [], error: null }
      ),
    rpc: rpcMock,
    auth: { getUser: () => Promise.resolve({ data: { user: { id: USER_A } } }) },
    channel: () => ({
      on: () => ({ subscribe: () => ({}) }),
    }),
    removeChannel: vi.fn(),
    functions: { invoke: vi.fn(() => Promise.resolve({ data: null, error: null })) },
  },
}));

// Importado depois dos mocks (import dinâmico dentro do render helper)
async function renderFicha() {
  const { default: EditarFichaV3 } = await import("./EditarFichaV3");
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/editar-ficha-v3/${FICHA_ID}`]}>
        <Routes>
          <Route path="/editar-ficha-v3/:id" element={<EditarFichaV3 />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function baseFicha(overrides: Record<string, unknown>) {
  return {
    id: FICHA_ID,
    tipo: "aluguel",
    status: "ativa",
    codigo_ficha: "TESTE-1",
    vendedor_id: USER_A,
    unidade_id: 9990,
    pago: false,
    nome_cliente: "Cliente Teste",
    telefone_cliente: null,
    cliente_id: null,
    valor: 100,
    ...overrides,
  };
}

// O primeiro render pagava o import da tela dentro dos 5 s do teste e,
// com a suíte inteira em paralelo, estourava. Aquecer aqui tira o custo dele.
beforeAll(async () => {
  await import("./EditarFichaV3");
}, 30000);

beforeEach(() => {
  authState.user = { id: USER_A };
  authState.activeUnidade = { role: "vendedor" };
  rpcMock.mockClear();
  insertCalls.length = 0;
  updateCalls.length = 0;
});

// Design "Pamplona · Editar Ficha" (01/12/2026): datas, status, fios e cor da
// camisa e sapato ficam num bloco no fim da tela, fechado. Ele só esconde.
describe("EditarFichaV3 — Informações adicionais da ficha", () => {
  const BOTAO = { name: /Informações adicionais da ficha/ };

  it("começa fechado e abre pelo botão, com aria-expanded", async () => {
    fichaMock = baseFicha({ vendedor_id: USER_A, status: "ativa" });
    await renderFicha();

    const botao = await screen.findByRole("button", BOTAO);
    expect(botao).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Data de Retirada")).not.toBeInTheDocument();
    expect(screen.queryByText("Fios")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Status")).not.toBeInTheDocument();

    await userEvent.click(botao);
    expect(botao).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Data de Retirada")).toBeInTheDocument();
    expect(screen.getByText("Fios")).toBeInTheDocument();
    expect(screen.getByText("Cor da Camisa")).toBeInTheDocument();
    expect(screen.getByLabelText("Status")).toHaveValue("Ativa");
  });

  it("fechado, o salvar grava as datas, a camisa e o sapato que estão escondidos", async () => {
    fichaMock = baseFicha({
      vendedor_id: USER_A, status: "ativa",
      data_retirada: "2026-12-10", data_devolucao: "2026-12-14", data_festa: "2026-12-12",
      camisa: "3", camisa_fios: "140", camisa_cor: "Branco", sapato: "41", sapato_tipo: "Social",
    });
    await renderFicha();

    expect(await screen.findByRole("button", BOTAO)).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(screen.getByRole("button", { name: "Atualizar Ficha" }));

    await waitFor(() => expect(updateCalls.some(u => u.table === "fichas")).toBe(true));
    const gravado = updateCalls.find(u => u.table === "fichas")!.payload;
    expect(gravado).toMatchObject({
      data_retirada: "2026-12-10", data_devolucao: "2026-12-14", data_festa: "2026-12-12",
      camisa: "3", camisa_fios: "140", camisa_cor: "Branco", sapato: "41", sapato_tipo: "Social",
    });
  });

  it("validação com o bloco fechado: código vazio barra o salvar sem depender do bloco", async () => {
    fichaMock = baseFicha({ vendedor_id: USER_A, status: "pendente", codigo_ficha: null, data_retirada: "2026-12-10" });
    const { toast } = await import("@/hooks/use-toast");
    vi.mocked(toast).mockClear();
    await renderFicha();

    expect(await screen.findByRole("button", BOTAO)).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(screen.getByRole("button", { name: "Lançar Ficha" }));

    await waitFor(() => {
      expect(vi.mocked(toast)).toHaveBeenCalledWith(
        expect.objectContaining({ description: "Código da ficha é obrigatório" })
      );
    });
    expect(updateCalls.filter(u => u.table === "fichas")).toHaveLength(0);
    // O código mora no Cabeçalho, fora do bloco: ele continua fechado.
    expect(screen.getByRole("button", BOTAO)).toHaveAttribute("aria-expanded", "false");
  });

  it("seções de peças começam fechadas mesmo com dado (Igor, 01/12)", async () => {
    fichaMock = baseFicha({ vendedor_id: USER_A, status: "ativa", paleto: "50", calca: "48", camisa: "3", paleto_categoria: "Básico" });
    await renderFicha();

    expect(await screen.findByRole("button", { name: "Paletó / Calça" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Camisa" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByDisplayValue("50")).not.toBeInTheDocument();
  });

  it("ficha travada: a seção fechada abre e mostra o valor, sem deixar editar", async () => {
    fichaMock = baseFicha({ vendedor_id: USER_B, status: "ativa", paleto: "50", paleto_categoria: "Básico" });
    await renderFicha();
    await screen.findByText("Ficha de outro vendedor");

    const secao = screen.getByRole("button", { name: "Paletó / Calça" });
    expect(secao).toBeEnabled();
    await userEvent.click(secao);
    expect(secao).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByDisplayValue("50")).toBeDisabled();
  });

  it("ficha de outro vendedor: dentro do bloco os campos seguem travados", async () => {
    // Com as opções mockadas vazias, a tela mostra o valor que a ficha já tem.
    fichaMock = baseFicha({ vendedor_id: USER_B, status: "ativa", camisa_fios: "140" });
    await renderFicha();
    await screen.findByText("Ficha de outro vendedor");

    await userEvent.click(screen.getByRole("button", BOTAO));
    expect(screen.getByRole("button", { name: "140" })).toBeDisabled();
    expect(screen.getAllByRole("button", { name: /Selecione/ })[0]).toBeDisabled();
  });
});

describe("EditarFichaV3 — dono da ficha", () => {
  it("ficha pendente (1º save): botão 'Lançar Ficha' e núcleo editável", async () => {
    fichaMock = baseFicha({ vendedor_id: USER_A, status: "pendente" });
    await renderFicha();

    expect(await screen.findByRole("button", { name: "Lançar Ficha" })).toBeInTheDocument();
    const nome = screen.getByDisplayValue("Cliente Teste");
    expect(nome).not.toBeDisabled();
    expect(screen.queryByText("Ficha de outro vendedor")).not.toBeInTheDocument();
  });

  it("ficha já lançada (2º save+): botão 'Atualizar Ficha'", async () => {
    fichaMock = baseFicha({ vendedor_id: USER_A, status: "ativa" });
    await renderFicha();

    expect(await screen.findByRole("button", { name: "Atualizar Ficha" })).toBeInTheDocument();
  });
});

describe("EditarFichaV3 — tags sem cliente (descarte avisado)", () => {
  it("salvar com tags e sem telefone: avisa 'Tags não salvas' e não insere vínculo", async () => {
    fichaMock = baseFicha({ vendedor_id: USER_A, status: "ativa", telefone_cliente: null, cliente_id: null });
    const { toast } = await import("@/hooks/use-toast");
    await renderFicha();

    // Seleciona a tag padrão e salva
    await userEvent.click(await screen.findByRole("button", { name: "cliente vip" }));
    await userEvent.click(screen.getByRole("button", { name: "Atualizar Ficha" }));

    await waitFor(() => {
      expect(vi.mocked(toast)).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Tags não salvas" })
      );
    });
    expect(insertCalls).not.toContain("relacao_cliente_tag");
  });
});

describe("EditarFichaV3 — ficha de OUTRO vendedor (requisitos a/b/d)", () => {
  beforeEach(() => {
    fichaMock = baseFicha({ vendedor_id: USER_B, status: "ativa", pago: false });
  });

  it("(a) mostra aviso, núcleo somente-leitura e SEM botão de salvar", async () => {
    await renderFicha();

    expect(await screen.findByText("Ficha de outro vendedor")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Cliente Teste")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Atualizar Ficha" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Lançar Ficha" })).not.toBeInTheDocument();
  });

  it("(b) seção de provas continua disponível", async () => {
    await renderFicha();
    expect(await screen.findByRole("button", { name: /Adicionar Prova/i })).toBeEnabled();
  });

  // IGO-943: o interruptor "Pago" (marcar_ficha_paga) deu lugar ao bloco de
  // pagamentos. Na ficha de outro vendedor não há "Salvar", então o bloco tem
  // o próprio botão, e ele grava só pela RPC nova.
  // Desde o pagamento único (04/12), a ficha lê o conjunto e lança por
  // pagamentos_lancar_ficha, que divide entre a ficha e os pedidos no banco.
  it("(d) lança pagamento e grava por pagamentos_lancar_ficha, sem marcar_ficha_paga", async () => {
    rpcMock.mockImplementation((fn: string) =>
      Promise.resolve({
        data: fn === "pagamentos_do_conjunto"
          ? { total_venda: 100, garantia_lida: 0, recebido: 0, valor_aberto: 100, selo: "em_aberto", vendas: [], pagamentos: [] }
          : ["pag-1"],
        error: null,
      }),
    );
    await renderFicha();
    await screen.findByText("Ficha de outro vendedor");

    await userEvent.click(await screen.findByRole("button", { name: /Lançar Pagamento/i }));
    await userEvent.click(screen.getByRole("button", { name: "PIX" }));
    await userEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await userEvent.click(await screen.findByRole("button", { name: "Salvar pagamentos" }));

    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith("pagamentos_lancar_ficha", {
        p_ficha_id: FICHA_ID,
        p_origem: "app_vendedor",
        p_pagamentos: [{ forma: "pix", valor: 100, parcelas: 1, natureza: "pagamento" }],
      });
    });
    expect(rpcMock).not.toHaveBeenCalledWith("marcar_ficha_paga", expect.anything());
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });
});
