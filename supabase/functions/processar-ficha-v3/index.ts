import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { chaveServico } from '../_shared/chaves.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const ACCEPTED_FORMATS = new Set(['image/jpeg', 'image/png', 'image/heic', 'image/heif'])
const MAX_SIZE = 25 * 1024 * 1024 // 25MB (alinhado ao file_size_limit do bucket)
const DEFAULT_DDD = '44'
const OCR_MODEL = 'gpt-5.4'

// ============================================================
// PROMPT OCR
// ============================================================

const SYSTEM_MESSAGE = `Você é um leitor especializado em fichas de atendimento manuscritas da Flavio Pamplona Alfaiataria.
Retorne EXCLUSIVAMENTE um objeto JSON válido. Sem markdown, sem texto adicional, sem explicações.

Catálogo de referência:
- Tipo: "aluguel", "venda" ou "ajuste". "1º aluguel" mapeia para "aluguel".
- Paletó: modelo, tecido e tamanho conforme escrito.
- Calça: número ou tamanho. Atenção à anotação "do número".
- Camisa: cor, tecido e tamanho conforme escrito.
- Sapato: modelo e número conforme escrito.
- Valores: string numérica sem símbolo de moeda (ex: "350.00").
- Datas: formato YYYY-MM-DD.`

const USER_PROMPT = `Leia a ficha na imagem e extraia todos os campos visíveis.

Regras obrigatórias:
1. Datas: formato YYYY-MM-DD. Ano com 2 dígitos (ex: 26) → 2026. Nunca inverta a ordem DD/MM/AA.
2. Nome: nome completo sem abreviações, exatamente como escrito.
3. Telefone: normalize para 55xx9xxxxxxxx. Sem DDI → adicione 55. Sem nono dígito → adicione 9.
4. Tipo: exatamente "aluguel", "venda" ou "ajuste". "1º aluguel" → "aluguel".
5. Peças: capture a descrição e o valor da primeira linha de cada seção separadamente.
6. Valores: string numérica sem símbolos (ex: "350.00"). Separador decimal é ponto.
7. pago: true se houver carimbo ou marcação de pago no rodapé. false caso contrário.
8. Campos ilegíveis ou ausentes: null. Nunca invente valores.

Retorne JSON com exatamente este schema:
{
  "numero_ficha": string | null,
  "cliente_nome": string | null,
  "cliente_telefone": string | null,
  "tipo": "aluguel" | "venda" | "ajuste" | null,
  "data_retirada": string | null,
  "data_devolucao": string | null,
  "data_festa": string | null,
  "paleto": { "descricao": string | null, "valor": string | null } | null,
  "calca": { "descricao": string | null, "valor": string | null } | null,
  "camisa": { "descricao": string | null, "valor": string | null } | null,
  "sapato": { "descricao": string | null, "valor": string | null } | null,
  "valor_total": string | null,
  "garantia": string | null,
  "pago": boolean | null
}`

// ============================================================
// HELPERS: normalização
// ============================================================

function normalizeTelefone(raw: unknown): string | null {
  if (!raw) return null
  let d = String(raw).replace(/\D+/g, '')
  if (!d) return null

  if (d.startsWith('55')) {
    const rest = d.slice(2)
    if (rest.length < 10) return null
    const ddd = rest.slice(0, 2)
    let local = rest.slice(2)
    if (local.length === 8) local = '9' + local
    if (local.length > 9) local = local.slice(-9)
    return `55${ddd}${local}`
  }

  if (d.length === 11) return `55${d}`

  if (d.length === 10) {
    const ddd = d.slice(0, 2)
    const local = '9' + d.slice(2)
    return `55${ddd}${local}`
  }

  if (d.length === 8) d = '9' + d
  if (d.length === 9) return `55${DEFAULT_DDD}${d}`

  return null
}

function pickTipo(value: unknown): string | null {
  if (!value) return null
  const v = String(value).toLowerCase().replace(/\s+/g, '')
  if (v === '1aluguel' || v === '1ºaluguel' || v === '1oaluguel') return 'aluguel'
  return ['aluguel', 'venda', 'ajuste'].includes(v) ? v : null
}

function parseValor(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const s = String(value).replace(/[^\d,\.]/g, '').replace(',', '.')
  const n = parseFloat(s)
  return isNaN(n) ? null : n
}

type Secao = { descricao?: unknown; valor?: unknown } | null | undefined

function parseOcrToDbFields(ocr: Record<string, unknown>) {
  const paleto = ocr.paleto as Secao
  const calca  = ocr.calca  as Secao
  const camisa = ocr.camisa as Secao
  const sapato = ocr.sapato as Secao

  return {
    codigo_ficha:     String(ocr.numero_ficha ?? '').trim() || null,
    nome_cliente:     String(ocr.cliente_nome ?? '').trim() || null,
    telefone_cliente: normalizeTelefone(ocr.cliente_telefone),
    tipo:             pickTipo(ocr.tipo),
    data_retirada:    (ocr.data_retirada  as string) || null,
    data_devolucao:   (ocr.data_devolucao as string) || null,
    data_festa:       (ocr.data_festa     as string) || null,
    paleto:           paleto?.descricao ? String(paleto.descricao).trim() : null,
    calca:            calca?.descricao  ? String(calca.descricao).trim()  : null,
    camisa:           camisa?.descricao ? String(camisa.descricao).trim() : null,
    sapato:           sapato?.descricao ? String(sapato.descricao).trim() : null,
    valor:            parseValor(ocr.valor_total),
    valor_paleto:     parseValor(paleto?.valor),
    valor_calca:      parseValor(calca?.valor),
    valor_camisa:     parseValor(camisa?.valor),
    garantia:         parseValor(ocr.garantia),
    pago:             typeof ocr.pago === 'boolean' ? ocr.pago : null,
  }
}

function imageToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 8192
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

// ============================================================
// OCR: Chat Completions com timeout
// ============================================================

async function callOpenAI(base64: string, mimeType: string): Promise<Record<string, unknown>> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${Deno.env.get('OPENAI_API_KEY')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: OCR_MODEL,
      messages: [
        { role: 'system', content: SYSTEM_MESSAGE },
        {
          role: 'user',
          content: [
            { type: 'text', text: USER_PROMPT },
            { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } },
          ],
        },
      ],
      response_format: { type: 'json_object' },
    }),
    signal: AbortSignal.timeout(120_000),
  })

  if (!res.ok) {
    const body = await res.text()
    throw new Error(`OpenAI ${res.status}: ${body}`)
  }

  const data = await res.json()
  const text = data.choices?.[0]?.message?.content
  if (!text) throw new Error('Resposta vazia da OpenAI')

  return JSON.parse(text)
}

// ============================================================
// BACKGROUND: etapas 3 a 6
// ============================================================

// ============================================================
// MODO DEMONSTRAÇÃO
// ============================================================
// Ficha em unidade de demonstração não chama a OpenAI. Três motivos, em ordem de
// importância:
//
//   1. a apresentação não pode depender de serviço externo, nem de crédito;
//   2. o resultado precisa ser o MESMO no ensaio e na hora, porque o roteiro é
//      escrito contra ele. Daí ser sorteado por hash do id da ficha, e não por
//      random();
//   3. a foto é do papel que o apresentador tiver em mãos, e pode não ser uma
//      ficha de verdade.
//
// O que NÃO muda: a foto sobe para o bucket do mesmo jeito, no mesmo caminho. O
// apresentador tira a foto e quer vê-la de volta na tela, e isso é metade do
// efeito.
//
// O atraso é deliberado. Medido na produção, `tempo_processamento` tem p10 de 6s,
// p50 de 7s e p90 de 8s, uma distribuição bem apertada. Uma ficha "lida" em
// 200 ms não parece IA, parece truque.

const DEMO_CLIENTES: Array<[string, string]> = [
  ['Ricardo Menezes Albuquerque', '5544900000101'],
  ['Eduardo Tavares Pimentel',    '5544900000102'],
  ['Marcelo Siqueira Andrade',    '5544900000103'],
  ['Henrique Vasconcelos Lima',   '5544900000104'],
  ['Gustavo Rabelo Monteiro',     '5544900000105'],
  ['Leonardo Braga Figueiredo',   '5544900000106'],
]

const DEMO_PECAS: Array<{
  tipo: 'aluguel' | 'venda' | 'ajuste'
  paleto: [string, string] | null
  calca: [string, string] | null
  camisa: [string, string] | null
  sapato: [string, string] | null
}> = [
  // A proporção espelha a produção: aluguel domina, venda e ajuste aparecem.
  { tipo: 'aluguel', paleto: ['Paletó slim preto',        '420.00'], calca: ['Calça alfaiataria preta', '160.00'], camisa: ['Camisa branca 140 fios', '90.00'],  sapato: ['Social preto 41', '0.00'] },
  { tipo: 'aluguel', paleto: ['Paletó azul marinho',      '380.00'], calca: ['Calça azul marinho',     '150.00'], camisa: ['Camisa branca 120 fios', '80.00'],  sapato: null },
  { tipo: 'aluguel', paleto: ['Paletó cinza chumbo',      '400.00'], calca: ['Calça cinza',            '150.00'], camisa: null,                                  sapato: ['Social marrom 42', '0.00'] },
  { tipo: 'aluguel', paleto: ['Paletó preto slim',        '440.00'], calca: ['Calça preta',            '170.00'], camisa: ['Camisa off white 140 fios', '95.00'], sapato: null },
  { tipo: 'venda',   paleto: ['Paletó sob medida Reda',  '3200.00'], calca: ['Calça sob medida',       '890.00'], camisa: ['Camisa sob medida',      '420.00'],  sapato: null },
  { tipo: 'ajuste',  paleto: ['Ajuste de manga',          '120.00'], calca: ['Ajuste de barra',         '80.00'], camisa: null,                                  sapato: null },
]

/** Hash estável e pequeno, só para sortear de forma reprodutível. */
function hashDemo(texto: string): number {
  let h = 0
  for (let i = 0; i < texto.length; i++) {
    h = (h * 31 + texto.charCodeAt(i)) >>> 0
  }
  return h
}

function diaDemo(offset: number): string {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  return d.toISOString().slice(0, 10)
}

function ocrDemonstracao(fichaId: string): Record<string, unknown> {
  const h = hashDemo(fichaId)
  const [nome, telefone] = DEMO_CLIENTES[h % DEMO_CLIENTES.length]
  const pecas = DEMO_PECAS[(h >>> 3) % DEMO_PECAS.length]

  const secao = (v: [string, string] | null) =>
    v ? { descricao: v[0], valor: v[1] } : null

  const total = [pecas.paleto, pecas.calca, pecas.camisa, pecas.sapato]
    .reduce((acc, p) => acc + (p ? parseFloat(p[1]) : 0), 0)

  return {
    // Derivado do id da ficha para nunca colidir com o índice único de
    // (unidade_id, codigo_ficha), que trataria a repetição como refoto.
    numero_ficha: 'D' + fichaId.replace(/-/g, '').slice(0, 6).toUpperCase(),
    cliente_nome: nome,
    cliente_telefone: telefone,
    tipo: pecas.tipo,
    data_retirada: diaDemo(7),
    data_devolucao: diaDemo(23),
    data_festa: diaDemo(21),
    paleto: secao(pecas.paleto),
    calca: secao(pecas.calca),
    camisa: secao(pecas.camisa),
    sapato: secao(pecas.sapato),
    valor_total: total.toFixed(2),
    garantia: null,
    pago: false,
  }
}

/** 6 a 8 segundos, determinístico por ficha, como a produção mede. */
function atrasoDemonstracao(fichaId: string): number {
  return 6000 + (hashDemo(fichaId) % 2500)
}

async function processarBackground(
  supabase: ReturnType<typeof createClient>,
  fichaId: string,
  imageBytes: Uint8Array,
  mimeType: string,
  startTime: number,
) {
  let uploadOk = false
  let base64: string | null = null

  // Cadastro que a ficha já tinha ao nascer. Quando ela veio de uma atividade
  // do funil, `cliente_id`, `nome_cliente` e `telefone_cliente` são do cliente
  // do card, escolhidos por quem está atendendo, não lidos do papel. É a
  // leitura que sustenta a guarda da etapa 6. Serve também a checagem de
  // duplicata (etapa 5.5), que antes buscava a unidade por conta própria.
  const { data: fichaAtual } = await supabase
    .from('fichas')
    .select('unidade_id, cliente_id, nome_cliente, telefone_cliente, oportunidade_id')
    .eq('id', fichaId)
    .single()

  // Mundo da ficha, derivado da UNIDADE dela e no servidor. Esta função roda com
  // service role, então `auth.uid()` é NULL e o banco não tem como decidir por
  // ela. Nada disso vem do corpo da requisição, de propósito.
  let mundoDemo = false
  if (fichaAtual?.unidade_id != null) {
    const { data: unidadeDaFicha } = await supabase
      .from('unidades')
      .select('is_demo')
      .eq('id', fichaAtual.unidade_id)
      .maybeSingle()
    mundoDemo = unidadeDaFicha?.is_demo === true
  }

  // Etapas 3 + 4: upload e base64 em paralelo
  const [uploadResult, base64Result] = await Promise.allSettled([
    // Etapa 3: upload no Storage
    (async () => {
      const { error } = await supabase.storage
        .from('fichas')
        .upload(`${fichaId}.jpg`, imageBytes, { contentType: mimeType, upsert: true })
      if (error) throw error
    })(),
    // Etapa 4: conversão base64
    Promise.resolve(imageToBase64(imageBytes)),
  ])

  if (uploadResult.status === 'fulfilled') {
    uploadOk = true
    await supabase.from('fichas').update({ url_bucket: `${fichaId}.jpg` }).eq('id', fichaId)
  }

  if (base64Result.status === 'rejected') {
    await supabase.from('fichas').update({
      status: 'erro',
      erro_etapa: 'conversao_base64',
    }).eq('id', fichaId)
    return
  }

  base64 = base64Result.value

  // Etapa 5: OCR com retry
  let ocrResult: Record<string, unknown> | null = null

  // Unidade de demonstração: resultado enlatado, sem OpenAI. O laço abaixo não
  // roda, porque a condição dele exige `!ocrResult`.
  if (mundoDemo) {
    await new Promise(r => setTimeout(r, atrasoDemonstracao(fichaId)))
    ocrResult = ocrDemonstracao(fichaId)
    await supabase.from('fichas').update({ ocr_tentativa: 1 }).eq('id', fichaId)
  }

  for (let tentativa = 1; tentativa <= 2 && !ocrResult; tentativa++) {
    await supabase.from('fichas').update({ ocr_tentativa: tentativa }).eq('id', fichaId)

    try {
      ocrResult = await callOpenAI(base64, mimeType)
      // Debug: guarda o JSON bruto exatamente como o OCR devolveu, antes de
      // qualquer parse/normalização e antes dos ajustes do vendedor. Falha
      // aqui nunca deve interromper o processamento da ficha.
      try {
        await supabase.from('fichas_ocr_log').insert({
          ficha_id: fichaId,
          raw: ocrResult,
          modelo: OCR_MODEL,
          tentativa,
        })
      } catch (logErr) {
        console.error('Falha ao gravar fichas_ocr_log', logErr)
      }
      break
    } catch {
      if (tentativa < 2) {
        await new Promise(r => setTimeout(r, 5_000))
      } else {
        await supabase.from('fichas').update({
          status: 'erro',
          erro_etapa: 'ocr',
        }).eq('id', fichaId)
        return
      }
    }
  }

  if (!ocrResult) return

  // Etapa 5.5: verificar numero_ficha duplicado (único POR UNIDADE, não global)
  const numeroFicha = String(ocrResult.numero_ficha ?? '').trim() || null
  if (numeroFicha) {
    // Unidade da ficha atual. A checagem de duplicata é restrita a ela.
    const unidadeAtual = fichaAtual?.unidade_id ?? null

    let dupSel = supabase
      // `cliente_id` e `oportunidade_id` da ORIGINAL servem à transferência de
      // card mais abaixo: só transfere para original do mesmo cliente e que
      // ainda não tem card.
      .from('fichas')
      .select('id, cliente_id, oportunidade_id')
      .eq('codigo_ficha', numeroFicha)
      .neq('id', fichaId)
      .in('status', ['ativa', 'pendente'])
      .limit(1)
    if (unidadeAtual !== null) dupSel = dupSel.eq('unidade_id', unidadeAtual)
    const { data: fichasExistentes } = await dupSel

    const fichaExistente = fichasExistentes?.[0] ?? null

    if (fichaExistente) {
      // Ficha duplicada. Ela NÃO vai para 'erro' e NÃO é apagada pelo front.
      //
      // Investigação de 01/09/2026 (IGO-182): a duplicata é a MESMA ficha de
      // papel fotografada de novo, e a refoto costuma ser tentativa de
      // atualizar. No caso real de 31/08, o valor no papel tinha subido de 300
      // para 800. Isso define o que esta linha precisa ser: um registro do que o
      // papel dizia, e não lixo a descartar.
      //
      // POR QUE 'inativa', e não 'erro':
      //   · o front apagava esta linha, e o `oportunidade_id` dela ia junto, o
      //     que deixava o card do funil aberto para sempre e sem rastro (o
      //     delete não passa por `excluir_ficha` e a FK de `fichas_ocr_log` é
      //     ON DELETE CASCADE, então o log do OCR ia embora também);
      //   · 'erro' é a caixa de entrada de problemas do vendedor (painel "Erros
      //     recentes"). Duplicata não pede ação dele: ele é levado à ficha
      //     original e segue o atendimento.
      //
      // 'inativa' fica fora de tudo que importa porque todo mundo relevante usa
      // allowlist: faturamento, vw_atendimentos, o gatilho de auto-ganha e o
      // índice de código único. Ou seja, o vínculo com a oportunidade sobrevive
      // sem que a ficha duplicada possa fechar o card.
      //
      // O QUE É GRAVADO: tudo que o OCR leu, MENOS o `codigo_ficha`.
      //   · os campos do papel são o que permite dizer ao vendedor e à gestão O
      //     QUE mudou. Sem eles a linha fica muda, porque a leitura vive só em
      //     `fichas_ocr_log`, que nenhum front lê;
      //   · aqui NÃO vale a guarda "o card manda sobre o OCR" da etapa 6: o
      //     propósito desta linha é registrar o papel, então o papel manda.
      //     `cliente_id` não é tocado, e é ele que decide a transferência de card
      //     mais abaixo;
      //   · `codigo_ficha` vai a null, e quem exige isso NÃO é o índice único: ele
      //     é parcial em ativa/pendente, então linha 'inativa' com código não
      //     colide. Quem exige é a busca de ficha por código do `ProvaAvulsaModal`,
      //     que filtra por DENYLIST (`.neq('status','avulso')` mais `.limit(1)`):
      //     uma 'inativa' que guardasse o código entraria nessa busca e poderia
      //     ser devolvida em lugar da original, sem determinismo. As outras duas
      //     buscas por código usam allowlist e não têm o problema.
      //     `ficha_original_id` guarda o caminho de volta, e a original tem o
      //     código, então nada se perde.
      //     (Justificativa trocada em 03/09/2026, IGO-247: antes o motivo citado
      //     era o reprocessamento, que deixou de existir.)
      let doPapel: Partial<ReturnType<typeof parseOcrToDbFields>> = {}
      try {
        doPapel = parseOcrToDbFields(ocrResult)
      } catch {
        // Parse quebrado não impede a marcação: a linha e a foto ainda valem.
        doPapel = {}
      }

      await supabase.from('fichas').update({
        ...doPapel,
        codigo_ficha: null,
        status: 'inativa',
        erro_etapa: 'ficha_duplicada',
        ficha_original_id: fichaExistente.id,
      }).eq('id', fichaId)

      // ── A ficha ORIGINAL assume o card ────────────────────────────────
      // Quando a refoto veio de dentro de uma atividade do funil, o card ficaria
      // aberto para sempre: a duplicata é 'inativa' e o gatilho de ganho só
      // dispara em ativa/avulso. Mas a venda EXISTE, e está na original.
      //
      // Duas guardas, e são o que torna isto seguro:
      //   · mesmo cliente. Original de outro cliente significa ficha errada ou
      //     código que colide entre clientes, e aí o card fica aberto de
      //     propósito, para olho humano;
      //   · original ainda sem card. `uq_oportunidade_ficha` garante uma ficha
      //     por card, então transferir para uma original já vinculada falharia.
      //     Card aberto também é a resposta certa aqui: dois cards para o mesmo
      //     cliente é situação estranha que merece inspeção.
      //
      // Comissão não entra nesta conta: ela sai de `fichas.vendedor_id` e foi
      // decidida quando a original foi lançada. Ganhar card é métrica de funil,
      // não evento de dinheiro (apurado em 01/09; nenhuma função cruza
      // `responsavel_id` com valor).
      //
      // O jeito de fechar é gravar `oportunidade_id` na ORIGINAL e deixar o
      // `trg_ficha_fecha_oportunidade` fazer o trabalho: ele ganha o card,
      // conclui a atividade que esperava a ficha, cancela as irmãs e loga.
      // Reimplementar esses efeitos aqui seria duplicar mecanismo testado, e
      // meia implementação (ganhar o card sem concluir a atividade) é pior que
      // nenhuma. Os outros 5 triggers de `fichas` foram conferidos: o de troca
      // de telefone passa porque o telefone não muda.
      const cardDaRefoto = fichaAtual?.oportunidade_id as string | null | undefined
      const mesmoCliente =
        !!fichaAtual?.cliente_id &&
        fichaAtual.cliente_id === fichaExistente.cliente_id
      const originalSemCard = !fichaExistente.oportunidade_id

      if (cardDaRefoto && mesmoCliente && originalSemCard) {
        const { error: errTransfer } = await supabase
          .from('fichas')
          .update({ oportunidade_id: cardDaRefoto })
          .eq('id', fichaExistente.id)
          // Corrida: se alguém vinculou a original nesse meio tempo, não passa.
          .is('oportunidade_id', null)

        if (errTransfer) {
          // Nunca derruba o processamento: a ficha inativa já está marcada e o
          // card continua aberto, que é o pior caso aceitável.
          console.error('Falha ao transferir o card para a ficha original:', errTransfer)
        }
      }

      return // não continua para o parse
    }
  }

  // Etapa 6: parse
  let dbFields: ReturnType<typeof parseOcrToDbFields>
  try {
    dbFields = parseOcrToDbFields(ocrResult)
  } catch {
    await supabase.from('fichas').update({
      status: 'erro',
      erro_etapa: 'parse',
    }).eq('id', fichaId)
    return
  }

  // Etapa 6: ficha nascida de um card não deixa o OCR mexer no cadastro.
  // Nome e telefone vieram do cliente da oportunidade; a letra da ficha de
  // papel é a fonte MENOS confiável que existe para telefone. Deixar o OCR
  // sobrescrever custaria caro nos dois sentidos: lendo null, apagaria o
  // telefone, e o save seguinte devolveria `cliente_id` a null, deixando o
  // card aberto para sempre; lendo um dígito errado, o `criar-cliente` da tela
  // de edição atualizaria o cliente REAL do card com o número errado, porque
  // para ficha já vinculada ele faz update por id. O vendedor continua podendo
  // corrigir os dois campos na tela antes de salvar (a ficha ainda é
  // 'pendente', então o bloqueio de troca de telefone não vale ainda).
  if (fichaAtual?.cliente_id) {
    dbFields.nome_cliente =
      (fichaAtual.nome_cliente as string | null) ?? dbFields.nome_cliente
    dbFields.telefone_cliente =
      (fichaAtual.telefone_cliente as string | null) ?? dbFields.telefone_cliente
  }

  // Etapa 6: busca cliente por telefone.
  // Só faz sentido para ficha órfã: se ela já nasceu com dono (veio de um
  // card), sugerir outro cliente lido do papel é convite ao duplicado, que é
  // exatamente o que o vínculo com a oportunidade veio resolver.
  let clienteEncontrado = false
  let clienteSugeridoId: string | null = null
  let clienteSugeridoNome: string | null = null

  if (!fichaAtual?.cliente_id && dbFields.telefone_cliente) {
    // O `.eq('is_demo', mundoDemo)` impede que um telefone lido do papel case com
    // cliente do outro mundo. Sem ele, a ficha da apresentação poderia sugerir (e
    // depois vincular) uma pessoa de verdade, e a ficha real poderia sugerir um
    // cliente fictício.
    const { data: cliente } = await supabase
      .from('clientes')
      .select('id, nome')
      .eq('telefone', dbFields.telefone_cliente)
      .eq('is_demo', mundoDemo)
      .maybeSingle()

    if (cliente) {
      clienteEncontrado = true
      clienteSugeridoId = cliente.id
      clienteSugeridoNome = cliente.nome
    }
  }

  // Retry upload se etapa 3 falhou
  if (!uploadOk) {
    const { error } = await supabase.storage
      .from('fichas')
      .upload(`${fichaId}.jpg`, imageBytes, { contentType: mimeType, upsert: true })
    if (!error) uploadOk = true
  }

  const tempoProcessamento = Math.round((Date.now() - startTime) / 1000)

  // Etapa 6: atualiza ficha com todos os dados OCR.
  // Se o upload da imagem falhou (ex.: erro de Storage), sinaliza erro_etapa='upload'
  // MANTENDO status='pendente': o OCR funcionou e os dados são válidos; a ficha
  // não é bloqueada, apenas avisada no cabeçalho (front). Em caso de sucesso,
  // limpa erro_etapa.
  await supabase.from('fichas').update({
    ...dbFields,
    ...(uploadOk
      ? { url_bucket: `${fichaId}.jpg`, erro_etapa: null }
      : { erro_etapa: 'upload' }),
    cliente_encontrado: clienteEncontrado,
    cliente_sugerido_id: clienteSugeridoId,
    cliente_sugerido_nome: clienteSugeridoNome,
    tempo_processamento: tempoProcessamento,
    status: 'pendente',
  }).eq('id', fichaId)
}

// ============================================================
// HANDLER PRINCIPAL
// ============================================================

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const startTime = Date.now()

  try {
    // Etapa 1: validação
    const formData = await req.formData()
    const imageFile        = formData.get('image')    as File   | null
    const userId           = formData.get('user_id')  as string | null
    // Card do funil, quando a foto foi tirada de dentro de uma atividade: a
    // ficha nasce ligada à oportunidade e o gatilho fecha o card ao promovê-la.
    const oportunidadeId   = formData.get('oportunidade_id') as string | null
    // ...e ligada ao CLIENTE do card, que era o pedaço que faltava. Sem isto o
    // dono da ficha só aparecia no fim, resolvido pelo telefone que o OCR
    // conseguisse ler do papel, e telefone que não casa faz o `criar-cliente`
    // abrir um cliente novo, deixando a ficha do cliente errado enquanto o card
    // fecha certo pelo vínculo explícito. Foi o bug de 24/08. Quem lança de
    // dentro da atividade já sabe de quem é a ficha; o papel não precisa contar.
    const clienteId        = formData.get('cliente_id')       as string | null
    const clienteNome      = formData.get('cliente_nome')     as string | null
    const clienteTelefone  = formData.get('cliente_telefone') as string | null
    // Loja do card. Ausente, vale a do perfil de quem tirou a foto, como sempre.
    const unidadeIdCard    = formData.get('unidade_id')       as string | null

    if (!userId)                                        return json({ error: 'unauthorized' }, 401)
    if (!imageFile)                                     return json({ error: 'image_required' }, 400)
    if (!ACCEPTED_FORMATS.has(imageFile.type))          return json({ error: 'invalid_format' }, 400)
    if (imageFile.size > MAX_SIZE)                      return json({ error: 'file_too_large' }, 400)

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      chaveServico(),
    )

    // Etapa 2: criação da ficha.
    //
    // Houve aqui um ramo de reprocessamento, acionado por um campo `ficha_id`
    // neste FormData. Removido em 03/09/2026 (IGO-247): nenhum front mandava
    // esse campo desde o revert `d75c815`, de 08/04/2026, então era código
    // inalcançável, e o botão "Reenviar Imagem" que deveria acioná-lo não
    // fazia nada. Falha de OCR nunca aconteceu em produção (zero fichas com
    // `erro_etapa` de ocr/parse/upload na história do banco), e o caminho para
    // ela é tirar outra foto, que gera ficha nova.
    const { data: profile } = await supabase
      .from('profiles')
      .select('unidade_id')
      .eq('id', userId)
      .single()

    const unidadeDoCard = unidadeIdCard ? Number(unidadeIdCard) : NaN

    const { data: ficha, error } = await supabase
      .from('fichas')
      .insert({
        vendedor_id: userId,
        status: 'pendente',
        unidade_id: Number.isFinite(unidadeDoCard) ? unidadeDoCard : profile?.unidade_id,
        oportunidade_id: oportunidadeId,
        // A ficha nasce com dono. O OCR preenche o resto por cima; estes três
        // ele não encosta. Ver a guarda da etapa 6 em processarBackground().
        cliente_id: clienteId,
        nome_cliente: clienteNome,
        telefone_cliente: clienteTelefone,
      })
      .select('id')
      .single()

    if (error || !ficha) return json({ error: 'Falha ao criar ficha' }, 500)

    const fichaId = ficha.id

    // Lê bytes antes do retorno (File não pode ser lido após a resposta)
    const imageBytes = new Uint8Array(await imageFile.arrayBuffer())

    EdgeRuntime.waitUntil(
      processarBackground(supabase, fichaId, imageBytes, imageFile.type, startTime)
    )

    return json({ ficha_id: fichaId })

  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Erro interno'
    return json({ error: message }, 500)
  }
})
