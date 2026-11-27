import { foldAdvisorNominalText } from './advisor-nominal-text.js';
import type { AdvisorCostCenterCatalogItem } from './advisor-cost-center-dimension.js';
import { resolveAdvisorCostCenterQuery } from './advisor-cost-center-dimension.js';
import { extractAdvisorCostCenterMention } from './resolve-advisor-conversational-cost-center.js';

/**
 * Escopo explícito da pergunta do usuário (não é filtro automático da UI).
 * Provenance: texto → resolução tenant-scoped. Sem IDs inventados.
 */
export const ADVISOR_ENTITY_SCOPES = ['TENANT', 'COST_CENTER'] as const;
export type AdvisorEntityScope = (typeof ADVISOR_ENTITY_SCOPES)[number];

export type ExplicitCostCenterScope =
  | { readonly status: 'ABSENT' }
  | {
      readonly status: 'FOUND';
      readonly query: string;
      readonly resolvedName: string;
      readonly costCenterId: string;
    }
  | {
      readonly status: 'AMBIGUOUS';
      readonly query: string;
      readonly candidates: readonly { readonly name: string; readonly code: string | null }[];
    };

export type AdvisorQuestionAnalyticalDemand = {
  readonly explicitCostCenter: ExplicitCostCenterScope;
  readonly wantsOutflow: boolean;
  /**
   * Entradas/recebimentos realizados de caixa (REALIZED_CASH INFLOW).
   * Não inclui faturamento (BILLING).
   */
  readonly wantsInflow: boolean;
  /**
   * Faturamento oficial (BILLING = realized.inflows + expected.receivables; vencido fora).
   * Distinto de wantsInflow.
   */
  readonly wantsBilling: boolean;
  /**
   * Pedido de lucro contábil / EBITDA / margem líquida — sem capability oficial de competência.
   * Não deve ser atendido por CASH_RESULT.
   */
  readonly wantsAccountingProfit: boolean;
  readonly wantsComparison: boolean;
  /** Pedido adicional de composição/explicação além de um agregado fechado. */
  readonly wantsCompositionOrDriver: boolean;
  readonly wantsOpenInvestigation: boolean;
  /**
   * Domínio PAYABLE/OBLIGATION (≠ REALIZED_CASH).
   * Pode ser só VALUE agregado (estoque) ou detalhe de títulos.
   */
  readonly wantsPayableObligation: boolean;
  /**
   * Detalhe/ranking/listagem/movements de títulos PAYABLE.
   * False quando a pergunta pede apenas VALUE/estoque agregado.
   */
  readonly wantsPayableTitleDetail: boolean;
};

export type DeterministicPathCapability = {
  readonly intentKind: string;
  readonly entityScope: AdvisorEntityScope;
  readonly metricFamily: 'BILLING' | 'REALIZED_CASH' | 'NOMINAL' | 'COST_CENTER' | 'SNAPSHOT' | 'LIMITATION';
  readonly operations: ReadonlySet<string>;
};

/**
 * Vocabulário estrutural genérico de centros de custo (vale para qualquer empresa).
 * Nada de marca ou nome de cliente aqui: prefixos de marca saem pela regra do catálogo
 * (token presente em todos os centros do tenant não discrimina nenhum).
 */
const STRUCTURAL_NAME_TOKENS = new Set([
  'centro',
  'centros',
  'custo',
  'unidade',
  'filial',
  'matriz',
]);

const MIN_DISTINCTIVE_TOKEN_LENGTH = 4;

/**
 * Detecta se a pergunta referencia um centro de custo do catálogo do tenant.
 * Match por nome completo, código ou token distintivo (>=4 chars, sem stopwords).
 */
export function detectExplicitCostCenterScope(
  content: string,
  catalog: readonly AdvisorCostCenterCatalogItem[],
): ExplicitCostCenterScope {
  if (catalog.length === 0) {
    return { status: 'ABSENT' };
  }

  const mention = extractAdvisorCostCenterMention(content);
  if (mention !== null && mention !== 'AMBIGUOUS') {
    const resolved = resolveAdvisorCostCenterQuery(catalog, mention);
    if (resolved.status === 'FOUND') {
      return {
        status: 'FOUND',
        query: mention,
        resolvedName: resolved.center.name,
        costCenterId: resolved.center.costCenterId,
      };
    }
    if (resolved.status === 'AMBIGUOUS') {
      return {
        status: 'AMBIGUOUS',
        query: mention,
        candidates: resolved.candidates.map((row) => ({ name: row.name, code: row.code })),
      };
    }
  }

  const foldedQuestion = foldAdvisorNominalText(content);
  const hits: Array<{
    readonly center: AdvisorCostCenterCatalogItem;
    readonly query: string;
  }> = [];

  const distinctive = distinctiveTokensByCenter(catalog);
  const fullNameHits = new Set<string>();
  for (const center of catalog) {
    const foldedName = foldAdvisorNominalText(center.name);
    const foldedCode = center.code === null ? '' : foldAdvisorNominalText(center.code);
    if (foldedName !== '' && hasWholePhrase(foldedQuestion, foldedName)) {
      hits.push({ center, query: center.name });
      fullNameHits.add(center.id);
      continue;
    }
    if (foldedCode !== '' && hasWholeToken(foldedQuestion, foldedCode)) {
      hits.push({ center, query: center.code ?? center.name });
      continue;
    }
    const token = (distinctive.get(center.id) ?? []).find((candidate) =>
      hasWholeToken(foldedQuestion, candidate),
    );
    if (token !== undefined) {
      hits.push({ center, query: token });
    }
  }
  // "Unidade Serra Sul" contém "Unidade Serra": vence o nome completo mais longo.
  if (fullNameHits.size > 1) {
    const names = hits
      .filter((hit) => fullNameHits.has(hit.center.id))
      .map((hit) => foldAdvisorNominalText(hit.center.name));
    for (let index = hits.length - 1; index >= 0; index -= 1) {
      const hit = hits[index]!;
      if (!fullNameHits.has(hit.center.id)) {
        continue;
      }
      const name = foldAdvisorNominalText(hit.center.name);
      if (names.some((other) => other !== name && hasWholePhrase(other, name))) {
        hits.splice(index, 1);
      }
    }
  }

  if (hits.length === 0) {
    // Token compartilhado por parte dos centros (não por todos, que seria marca):
    // a menção existe mas não identifica um só centro → AMBIGUOUS com candidatos.
    const shared = sharedTokenCandidates(catalog, foldedQuestion);
    if (shared !== null) {
      return {
        status: 'AMBIGUOUS',
        query: shared.token,
        candidates: shared.centers.map((row) => ({ name: row.name, code: row.code })),
      };
    }
  }

  const uniqueIds = [...new Set(hits.map((hit) => hit.center.id))];
  if (uniqueIds.length === 0) {
    // Tentativa via spans estruturais ("em X", sujeito antes de verbo financeiro).
    for (const span of extractStructuralEntitySpans(content)) {
      const resolved = resolveAdvisorCostCenterQuery(catalog, span);
      if (resolved.status === 'FOUND') {
        return {
          status: 'FOUND',
          query: span,
          resolvedName: resolved.center.name,
          costCenterId: resolved.center.costCenterId,
        };
      }
      if (resolved.status === 'AMBIGUOUS') {
        return {
          status: 'AMBIGUOUS',
          query: span,
          candidates: resolved.candidates.map((row) => ({ name: row.name, code: row.code })),
        };
      }
    }
    return { status: 'ABSENT' };
  }
  if (uniqueIds.length > 1) {
    const first = hits[0]!;
    return {
      status: 'AMBIGUOUS',
      query: first.query,
      candidates: hits.map((hit) => ({
        name: hit.center.name,
        code: hit.center.code,
      })),
    };
  }
  const hit = hits[0]!;
  return {
    status: 'FOUND',
    query: hit.query,
    resolvedName: hit.center.name,
    costCenterId: hit.center.id,
  };
}

export function deriveQuestionAnalyticalDemand(input: {
  readonly content: string;
  readonly comparison: boolean;
  readonly catalog?: readonly AdvisorCostCenterCatalogItem[];
}): AdvisorQuestionAnalyticalDemand {
  const folded = foldAdvisorNominalText(input.content);
  const explicitCostCenter = detectExplicitCostCenterScope(
    input.content,
    input.catalog ?? [],
  );
  const wantsOutflow =
    /\b(saidas?|gastos?|despesas?|pagamentos?|desembolsos?|consumiu caixa|gastou)\b/.test(
      folded,
    );
  // Stem alinhado a resolveAdvisorBillingIntent (\bfaturament sem boundary no meio).
  const wantsBilling =
    (/\bfaturament/.test(folded) ||
      /\b(faturei|faturamos|faturaram|faturou|faturado)\b/.test(folded)) &&
    !wantsOutflow;
  // REALIZED_CASH INFLOW — nunca colapsar faturamento aqui.
  const wantsInflowCash =
    /\b(entradas?|recebimentos?|entrou|entrar|recebi|recebeu)\b/.test(folded);
  const wantsInflow =
    (wantsInflowCash || /\breceitas?\b/.test(folded)) &&
    !wantsOutflow &&
    (!wantsBilling || wantsInflowCash);
  const wantsAccountingProfit =
    /\b(lucro\s+(?:liquido|contabil|operacional)|ebitda|margem\s+liquida)\b/.test(folded) &&
    !/\bresultado\s+de\s+caixa\b/.test(folded);
  const wantsCompositionOrDriver =
    /\be o que\b/.test(folded) ||
    (/\be qual\b/.test(folded) &&
      /\b(categor|composi|natureza|concentrou|explica|diferenc|saidas?|gastos?)\b/.test(
        folded,
      )) ||
    (input.content.match(/\?/g) ?? []).length >= 2 ||
    (/\bcategor/.test(folded) &&
      /\b(compar|diferenc|mais (?:do )?que|do que)\b/.test(folded)) ||
    /\b(composi[cç][aã]o|distribu|ranking de categor|top\s*\d+\s+categor)\b/.test(folded) ||
    (/\b(explica|concentrou)\b/.test(folded) &&
      /\b(compar|diferenc|mais (?:do )?que|do que|entre)\b/.test(folded));
  // Investigação aberta: interrogativo + domínio financeiro, sem ranking fechado.
  // Não usa frases coloquiais literais de homologação.
  const wantsOpenInvestigation =
    /^(?:o que|como|por que|porque)\b/.test(folded) &&
    (wantsOutflow ||
      wantsInflow ||
      wantsBilling ||
      /\b(caixa|resultado|moviment|categor|saidas?|gastos?)\b/.test(folded)) &&
    !/\b(?:maior|menores?|top\s*\d+|ranking)\b/.test(folded);

  const wantsPayableObligation = detectPayableObligationDemand(folded);
  const wantsPayableTitleDetail =
    wantsPayableObligation && detectPayableTitleDetailDemand(folded);

  return {
    explicitCostCenter,
    wantsOutflow,
    wantsInflow,
    wantsBilling,
    wantsAccountingProfit,
    wantsComparison: input.comparison,
    wantsCompositionOrDriver,
    wantsOpenInvestigation,
    wantsPayableObligation,
    wantsPayableTitleDetail,
  };
}

/**
 * Domínio PAYABLE/OBLIGATION — distinto de saída realizada de caixa.
 * Não hardcoda frases de homologação; usa cues estruturais de obrigação.
 */
function detectPayableObligationDemand(folded: string): boolean {
  if (
    /\b(?:a|para) pagar\b/.test(folded) ||
    /\bpagave(?:l|is)\b/.test(folded) ||
    /\bcontas? a pagar\b/.test(folded) ||
    /\bobrigac/.test(folded) ||
    /\btitulos?\b/.test(folded)
  ) {
    return true;
  }
  // Despesa registrada incluindo não realizadas / abertas (≠ só caixa realizado).
  if (
    /\bdespesas?\b/.test(folded) &&
    (/\b(?:nao realizadas?|ainda nao|em aberto|no geral)\b/.test(folded) ||
      /\bregistradas?\b/.test(folded) ||
      /\b(?:pagas?|quitadas?)\b.+\babertas?\b/.test(folded) ||
      /\babertas?\b.+\b(?:pagas?|quitadas?)\b/.test(folded))
  ) {
    return true;
  }
  // Listagem por status de obrigação (inclui follow-up conversacional).
  // Exige verbo de listagem + filtro de status; não cobre agregado VALUE.
  if (
    /\b(?:mostre|mostrar|mostra|liste|listar|quais)\b/.test(folded) &&
    /\b(?:abertas?|em aberto|quitadas?|pagas?)\b/.test(folded) &&
    !/\b(?:caixa|realizad|saidas?|entradas?)\b/.test(folded)
  ) {
    return true;
  }
  return false;
}

/**
 * Operação de detalhe PAYABLE (ranking/listagem/movements/vencimentos).
 * Agregado VALUE ("quanto/total/estoque a pagar") retorna false.
 */
function detectPayableTitleDetailDemand(folded: string): boolean {
  if (/\b(?:maior(?:es)?|menor(?:es)?|top\s*\d+|ranking)\b/.test(folded)) {
    return true;
  }
  if (/\b(?:liste|listar|lista|mostre|mostrar|mostra|enumere|enumera)\b/.test(folded)) {
    return true;
  }
  if (/\bquais\b/.test(folded)) {
    return true;
  }
  if (/\b(?:vencem|vencimento|vencimentos|vencidos?)\b/.test(folded)) {
    return true;
  }
  // Pedido explícito de títulos/contas individuais (não só o estoque).
  if (/\b(?:titulos?|contas?)\b/.test(folded) && !isPayableAggregateValueCue(folded)) {
    return true;
  }
  return false;
}

function isPayableAggregateValueCue(folded: string): boolean {
  return (
    /\b(?:quanto|total|estoque|saldo)\b/.test(folded) &&
    !/\b(?:maior(?:es)?|menor(?:es)?|top\s*\d+|ranking|quais|liste|listar|mostre|mostrar)\b/.test(
      folded,
    )
  );
}

/**
 * Um path determinístico só finaliza quando cobre métrica, escopo, dimensão e
 * composição pedidos. Caso contrário, a pergunta segue para o agente.
 */
export function canDeterministicPathFullyAnswer(input: {
  readonly demand: AdvisorQuestionAnalyticalDemand;
  readonly path: DeterministicPathCapability;
}): boolean {
  const { demand, path } = input;

  if (path.metricFamily === 'LIMITATION') {
    // Limitação nominal/CC só é terminal se a pergunta era realmente daquela autoridade.
    if (path.intentKind === 'FACTUAL_LIMITATION') {
      if (demand.explicitCostCenter.status !== 'ABSENT') {
        return false;
      }
      if (
        demand.wantsOutflow ||
        demand.wantsBilling ||
        demand.wantsAccountingProfit ||
        demand.wantsCompositionOrDriver ||
        demand.wantsOpenInvestigation
      ) {
        return false;
      }
      if (demand.wantsComparison) {
        return false;
      }
    }
    return true;
  }

  // Lucro contábil ≠ resultado de caixa — sem capability de competência publicada.
  if (demand.wantsAccountingProfit) {
    return false;
  }

  if (demand.explicitCostCenter.status === 'FOUND' || demand.explicitCostCenter.status === 'AMBIGUOUS') {
    if (path.entityScope !== 'COST_CENTER') {
      return false;
    }
  }

  // IDENTITY_AMBIGUITY é recusa estruturada de consolidação: o "por quê" já vem
  // dos fatos nominais; não depende de composição por categoria.
  if (demand.wantsCompositionOrDriver && path.intentKind !== 'IDENTITY_AMBIGUITY' && !path.operations.has('COMPOSITION') && !path.operations.has('BREAKDOWN') && !path.operations.has('MOVEMENTS')) {
    if (path.operations.has('COMPARE') && !path.operations.has('COMPOSITION')) {
      return false;
    }
  }

  if (demand.wantsOpenInvestigation && path.operations.has('COMPARE') && path.operations.size === 1) {
    return false;
  }

  if (demand.wantsOutflow && path.metricFamily === 'BILLING') {
    return false;
  }

  // BILLING não pode ser fechado por REALIZED_CASH / lookup de centro / nominal.
  // LIMITATION já retornou acima; aqui só restam famílias de métrica.
  if (demand.wantsBilling && path.metricFamily !== 'BILLING') {
    return false;
  }

  // Pedido só de entradas realizadas não fecha com BILLING puro.
  if (demand.wantsInflow && !demand.wantsBilling && path.metricFamily === 'BILLING') {
    return false;
  }

  // Pedido conjunto: faturamento + entradas — um único path de uma métrica não basta.
  if (
    demand.wantsBilling &&
    demand.wantsInflow &&
    (path.metricFamily === 'BILLING' || path.metricFamily === 'REALIZED_CASH')
  ) {
    return false;
  }

  // Detalhe de títulos PAYABLE não fecha só com snapshot/estoque agregado.
  if (demand.wantsPayableTitleDetail && path.metricFamily === 'SNAPSHOT') {
    return false;
  }

  return true;
}

export function deterministicPathCapabilityFromComposer(input: {
  readonly intentKind: string;
  readonly toolName: string | null;
  readonly hasCostCenterInFacts: boolean;
}): DeterministicPathCapability {
  const intentKind = input.intentKind;
  if (intentKind === 'FACTUAL_LIMITATION') {
    return {
      intentKind,
      entityScope: 'TENANT',
      metricFamily: 'LIMITATION',
      operations: new Set(['LIMITATION']),
    };
  }
  if (intentKind === 'MONTHLY_COMPARISON' || intentKind === 'MONTHLY_BILLING_WINNER') {
    return {
      intentKind,
      entityScope: 'TENANT',
      metricFamily: 'BILLING',
      operations: new Set(['COMPARE']),
    };
  }
  if (intentKind.startsWith('COST_CENTER_')) {
    const operations = new Set<string>(['LOOKUP']);
    if (intentKind === 'COST_CENTER_COMPARE') {
      operations.add('COMPARE');
    }
    if (intentKind === 'COST_CENTER_MOVEMENT_LINES') {
      operations.add('MOVEMENTS');
    }
    if (intentKind.includes('RANKING')) {
      operations.add('RANKING');
    }
    return {
      intentKind,
      entityScope: 'COST_CENTER',
      metricFamily: 'COST_CENTER',
      operations,
    };
  }
  if (intentKind === 'CATEGORY_BREAKDOWN') {
    return {
      intentKind,
      entityScope: input.hasCostCenterInFacts ? 'COST_CENTER' : 'TENANT',
      metricFamily: 'REALIZED_CASH',
      operations: new Set(['BREAKDOWN', 'COMPOSITION']),
    };
  }
  if (intentKind === 'CASH_MOVEMENT_LINES') {
    return {
      intentKind,
      entityScope: input.hasCostCenterInFacts ? 'COST_CENTER' : 'TENANT',
      metricFamily: 'REALIZED_CASH',
      operations: new Set(['MOVEMENTS']),
    };
  }
  if (intentKind.startsWith('SNAPSHOT_')) {
    return {
      intentKind,
      entityScope: 'TENANT',
      metricFamily: 'SNAPSHOT',
      operations: new Set(['SNAPSHOT']),
    };
  }
  if (
    intentKind === 'RANKING_WINNER' ||
    intentKind === 'RANKING_TOPN' ||
    intentKind === 'RANKING_SHARE' ||
    intentKind === 'LOOKUP' ||
    intentKind === 'COMPARISON' ||
    intentKind === 'IDENTITY_AMBIGUITY'
  ) {
    return {
      intentKind,
      entityScope: 'TENANT',
      metricFamily: 'NOMINAL',
      operations: new Set(['LOOKUP', 'RANKING', 'COMPARE']),
    };
  }
  return {
    intentKind,
    entityScope: 'TENANT',
    metricFamily: 'REALIZED_CASH',
    operations: new Set(['UNKNOWN']),
  };
}

export function toolsSupportingCostCenterQuery(): ReadonlySet<string> {
  return new Set([
    'cash_realized_breakdown',
    'cash_cost_center_lookup',
    'cash_result_cost_center_lookup',
    'compare_cash_cost_center',
    'cash_cost_center_movement_lines',
    'payable_titles',
  ]);
}

/**
 * Tokens que identificam um único centro dentro do catálogo DO TENANT.
 * - token estrutural genérico (centro, unidade…) nunca discrimina;
 * - token presente em todos os centros (prefixo de marca) não discrimina;
 * - token compartilhado por alguns centros não identifica nenhum deles sozinho
 *   (a ambiguidade fica para a resolução por menção, que lista candidatos).
 * Catálogo de um centro só: vale o token mais longo (sem comparação possível).
 * Ordenados do mais longo para o mais curto.
 */
function distinctiveTokensByCenter(
  catalog: readonly AdvisorCostCenterCatalogItem[],
): ReadonlyMap<string, readonly string[]> {
  const tokensById = new Map<string, readonly string[]>();
  const owners = new Map<string, Set<string>>();
  for (const center of catalog) {
    const tokens = [
      ...new Set(
        foldAdvisorNominalText(center.name)
          .split(/\s+/)
          .filter(
            (token) =>
              token.length >= MIN_DISTINCTIVE_TOKEN_LENGTH && !STRUCTURAL_NAME_TOKENS.has(token),
          ),
      ),
    ];
    tokensById.set(center.id, tokens);
    for (const token of tokens) {
      const set = owners.get(token) ?? new Set<string>();
      set.add(center.id);
      owners.set(token, set);
    }
  }
  const result = new Map<string, readonly string[]>();
  for (const [id, tokens] of tokensById) {
    const unique =
      catalog.length === 1
        ? tokens.slice().sort((a, b) => b.length - a.length).slice(0, 1)
        : tokens
            .filter((token) => owners.get(token)?.size === 1)
            .sort((a, b) => b.length - a.length);
    result.set(id, unique);
  }
  return result;
}

/**
 * Token da pergunta compartilhado por 2+ centros, mas não por todos.
 * Preferência pelo token mais longo; null quando não houver.
 */
function sharedTokenCandidates(
  catalog: readonly AdvisorCostCenterCatalogItem[],
  foldedQuestion: string,
): { readonly token: string; readonly centers: readonly AdvisorCostCenterCatalogItem[] } | null {
  if (catalog.length < 3) {
    // Com 2 centros, token comum aos dois é prefixo do catálogo inteiro (regra da marca).
    return null;
  }
  const owners = new Map<string, AdvisorCostCenterCatalogItem[]>();
  for (const center of catalog) {
    const tokens = new Set(
      foldAdvisorNominalText(center.name)
        .split(/\s+/)
        .filter(
          (token) =>
            token.length >= MIN_DISTINCTIVE_TOKEN_LENGTH && !STRUCTURAL_NAME_TOKENS.has(token),
        ),
    );
    for (const token of tokens) {
      owners.set(token, [...(owners.get(token) ?? []), center]);
    }
  }
  const candidates = [...owners.entries()]
    .filter(
      ([token, centers]) =>
        centers.length >= 2 &&
        centers.length < catalog.length &&
        hasWholeToken(foldedQuestion, token),
    )
    .sort((left, right) => right[0].length - left[0].length);
  const best = candidates[0];
  return best === undefined ? null : { token: best[0], centers: best[1] };
}

/** Frase inteira (limite de palavra), não substring: "serra" não casa "serrana". */
function hasWholePhrase(haystack: string, phrase: string): boolean {
  return hasWholeToken(haystack, phrase);
}

function hasWholeToken(haystack: string, token: string): boolean {
  if (token === '') {
    return false;
  }
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\s)${escaped}(?:\\s|$)`).test(` ${haystack} `);
}

function extractStructuralEntitySpans(content: string): string[] {
  const spans: string[] = [];
  const patterns = [
    /\bem\s+([A-Za-zÀ-ÿ][\wÀ-ÿ-]{1,40}(?:\s+[A-Za-zÀ-ÿ][\wÀ-ÿ-]{1,40}){0,3})(?=\s+(?:em|de|do|da|no|na|entre|para|por|[?.!,]|$))/gi,
    /^([A-Za-zÀ-ÿ][\wÀ-ÿ-]{2,40})\s+(?:gastou|consumiu|teve|representou|apresentou)/i,
    /\b(?:saidas?|gastos?|despesas?|entradas?)\s+de\s+([A-Za-zÀ-ÿ][\wÀ-ÿ-]{1,40}(?:\s+[A-Za-zÀ-ÿ][\wÀ-ÿ-]{1,40}){0,3})\s+em\b/i,
  ];
  for (const pattern of patterns) {
    // matchAll com flag global: sem `g`, `exec` em laço nunca avança (loop infinito).
    const global = pattern.flags.includes('g')
      ? pattern
      : new RegExp(pattern.source, `${pattern.flags}g`);
    for (const match of content.matchAll(global)) {
      const span = match[1]?.trim();
      if (span !== undefined && span.length >= 3) {
        spans.push(span);
      }
    }
  }
  return [...new Set(spans)];
}
