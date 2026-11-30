import { Prisma } from '../../../generated/prisma/client.js';
import { civilTodayInSaoPaulo } from '../../analytics/domain/analytical-timezone.js';
import { civilMonthKey, isValidMonthKey, shiftCivilMonthKey } from '../../analytics/domain/civil-calendar.js';
import type { OfficialBankBalanceBase } from '../../analytics/domain/projected-bank-balance.js';
import { monthlyBilling, monthlyExpenses } from '../../analytics/domain/monthly-cash-flow.js';
import type { MonthlyCashFlow } from '../../analytics/domain/types.js';
import type { AnalyticsService } from '../../analytics/services/analytics.service.js';
import type { MonthlyCashFlowService } from '../../analytics/services/monthly-cash-flow.service.js';
import type { CostCenterReadRepository } from '../../finance/repositories/cost-center-read.repository.js';
import type {
  AdvisorAnalyticalToolDefinition,
  AdvisorAnalyticalToolExecutor,
  AdvisorAnalyticalToolResult,
} from './advisor-analytical-tools.js';
import { serializeCurrentSnapshotViaUniversal } from './analytical/preload-analytical-parity.js';
import {
  buildBillingCostCenterMonthQuery,
  buildBillingCostCenterSeriesQuery,
} from './analytical/build-analytical-query-from-tool.js';
import { executeAnalyticalQuery } from './analytical/execute-analytical-query.js';

/**
 * Tools do modo agente. Todo número vem dos serviços oficiais da Dashboard
 * (MonthlyCashFlow, FinancialStockSnapshot, capability registry). Tenant vem do runtime.
 */
export const AGENT_MONTH_SUMMARY_TOOL_NAME = 'financial_month_summary';
export const AGENT_MONTH_SERIES_TOOL_NAME = 'financial_month_series';
export const AGENT_CURRENT_POSITION_TOOL_NAME = 'current_financial_position';
export const AGENT_LIST_COST_CENTERS_TOOL_NAME = 'list_cost_centers';
export const AGENT_BILLING_COST_CENTER_TOOL_NAME = 'billing_by_cost_center';
export const AGENT_COST_CENTER_RANKING_TOOL_NAME = 'cost_center_ranking';
export const AGENT_CONSULTANT_INDICATORS_TOOL_NAME = 'consultant_indicators';

/** Teto de centros consultados em uma chamada de ranking (cada centro = 1 fluxo mensal). */
export const AGENT_RANKING_MAX_COST_CENTERS = 40;
const RANKING_CONCURRENCY = 5;
const INDICATOR_WINDOWS = [3, 6, 12] as const;
const RANKING_METRICS_SCHEMA = ['billing', 'expenses'] as const;

export const AGENT_SERIES_MAX_MONTHS = 24;

const MONTH_KEY_SCHEMA = {
  type: 'string',
  description: 'Mês civil YYYY-MM.',
  pattern: '^\\d{4}-(0[1-9]|1[0-2])$',
} as const;

export const AGENT_EXTRA_TOOLS: readonly AdvisorAnalyticalToolDefinition[] = [
  {
    name: AGENT_MONTH_SUMMARY_TOOL_NAME,
    description:
      'Resumo oficial de UM mês da empresa inteira: faturamento, despesas, resultado do mês (monthResult = card Resultado da Home = faturamento − despesas, com margem), entradas/saídas realizadas, resultado de caixa realizado (cashResult, só o que já entrou − saiu), previsto a receber/pagar no prazo, vencidos do mês, cards "A receber" e "Contas a pagar" do mês (monthPendingReceivables/monthPendingPayables). "Custos/gastos/despesas" = campo expenses (card Despesas), nunca realizedOutflows. Para categorias use dashboard_month_expenses_by_category. Funciona para meses passados, atual e futuros (futuro = projeção pelos títulos em aberto).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['monthKey'],
      properties: { monthKey: MONTH_KEY_SCHEMA },
    },
  },
  {
    name: AGENT_MONTH_SERIES_TOOL_NAME,
    description:
      'Série mensal oficial da empresa inteira (até 24 meses terminando em endMonthKey): faturamento, despesas, entradas, saídas e resultado de caixa por mês. Use para melhor/pior mês, tendência, média, ano, trimestre, semestre ou projeção dos próximos meses (endMonthKey no futuro).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['endMonthKey', 'months'],
      properties: {
        endMonthKey: MONTH_KEY_SCHEMA,
        months: { type: 'integer', minimum: 1, maximum: AGENT_SERIES_MAX_MONTHS },
      },
    },
  },
  {
    name: AGENT_CURRENT_POSITION_TOOL_NAME,
    description:
      'Estoque TOTAL em aberto hoje, de TODOS os vencimentos (inclui parcelas de meses e anos futuros), e inadimplência. NÃO é o card "Contas a pagar"/"A receber" do mês: para isso use financial_month_summary (monthPendingPayables/monthPendingReceivables).',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: AGENT_LIST_COST_CENTERS_TOOL_NAME,
    description:
      'Lista os centros de custo cadastrados da empresa (nome, código, ativo). Use para conferir o nome exato antes de consultar um centro ou quando o usuário perguntar quais existem.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: AGENT_BILLING_COST_CENTER_TOOL_NAME,
    description:
      'Faturamento oficial de UM centro de custo em um mês (months=1) ou em uma série de meses terminando em monthKey.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['costCenterQuery', 'monthKey'],
      properties: {
        costCenterQuery: { type: 'string', description: 'Nome ou código do centro de custo.' },
        monthKey: MONTH_KEY_SCHEMA,
        months: { type: 'integer', minimum: 1, maximum: AGENT_SERIES_MAX_MONTHS },
      },
    },
  },
  {
    name: AGENT_COST_CENTER_RANKING_TOOL_NAME,
    description:
      'Faturamento (card Faturamento) e despesas (card Despesas) de TODAS as unidades/centros de custo ativos em um mês, com a participação de cada uma na empresa, ordenados pela métrica pedida. Use para "quanto faturou cada empresa/unidade" (metric=billing) e "qual empresa/unidade tem maior custo/gasto/despesa" (metric=expenses), ou para comparar unidades.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['monthKey', 'metric'],
      properties: {
        monthKey: MONTH_KEY_SCHEMA,
        metric: { type: 'string', enum: [...RANKING_METRICS_SCHEMA], description: 'billing = faturamento; expenses = despesas/custos/gastos.' },
      },
    },
  },
  {
    name: AGENT_CONSULTANT_INDICATORS_TOOL_NAME,
    description:
      'Indicadores de consultor da empresa inteira: médias mensais oficiais (faturamento, despesas, entradas, saídas, resultado de caixa) dos últimos N meses FECHADOS (sem o mês corrente), diferença média faturamento − despesas (não é lucro), saldo bancário oficial mais recente e fôlego de caixa em meses (saldo ÷ média de saídas realizadas). Também compara o último mês fechado com a média. Use para saúde financeira, "como estou?", e para avaliar custos novos.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        months: { type: 'integer', enum: [...INDICATOR_WINDOWS], description: 'Janela de meses fechados. Padrão 6.' },
      },
    },
  },
];

export type AdvisorAgentToolDependencies = {
  readonly cashFlow: Pick<MonthlyCashFlowService, 'getMonthlyCashFlow'>;
  readonly analytics: Pick<AnalyticsService, 'getFinancialStockSnapshot'>;
  readonly costCenters: Pick<CostCenterReadRepository, 'listByTenant'>;
  /** Último saldo bancário oficial consolidado (snapshots Conta Azul). Ausente = indisponível. */
  readonly bankBalance?: (input: {
    readonly tenantId: string;
    readonly now: Date;
  }) => Promise<OfficialBankBalanceBase | null>;
};

function amount(value: Prisma.Decimal | null | undefined): string | null {
  return value == null ? null : value.toString();
}

/** Projeção compacta das peças oficiais do mês. null = indisponível (nunca zero). */
export function summarizeAgentMonth(flow: MonthlyCashFlow) {
  const billing = monthlyBilling(flow);
  const expenses = monthlyExpenses(flow);
  // Card "Resultado" da Home: managerialResult = billing − monthlyExpenses (docs/11, CASH-4B).
  const result = billing !== null && expenses !== null ? billing.sub(expenses) : null;
  return {
    monthKey: flow.monthKey,
    billing: amount(billing),
    expenses: amount(expenses),
    monthResult: amount(result),
    monthResultMarginPercent:
      result !== null && billing !== null && !billing.isZero()
        ? result.div(billing).mul(100).toDecimalPlaces(1).toString()
        : null,
    realizedInflows: amount(flow.realized.inflows),
    realizedOutflows: amount(flow.realized.outflows),
    cashResult: amount(flow.realized.result),
    expectedReceivables: amount(flow.expected.receivables),
    expectedPayables: amount(flow.expected.payables),
    expectedResult: amount(flow.expected.result),
    overdueOfMonthReceivables: amount(flow.overdue.ofMonth.receivables),
    overdueOfMonthPayables: amount(flow.overdue.ofMonth.payables),
    // Cards "A receber"/"Contas a pagar" da Home: pendências com vencimento no mês (vencidos do mês + hoje + a vencer).
    monthPendingReceivables: amount(flow.stock.receivables.open),
    monthPendingPayables: amount(flow.stock.payables.open),
  };
}

async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += limit) {
    results.push(...(await Promise.all(items.slice(start, start + limit).map(run))));
  }
  return results;
}

function share(part: Prisma.Decimal, total: Prisma.Decimal | null): string | null {
  return total === null || total.isZero() ? null : part.div(total).mul(100).toDecimalPlaces(1).toString();
}

type RankingMetric = 'billing' | 'expenses';
const RANKING_METRICS: readonly RankingMetric[] = ['billing', 'expenses'];

/**
 * Faturamento e despesas oficiais de cada centro ativo no mês (monthlyBilling/monthlyExpenses do fluxo
 * filtrado pelo centro, mesma regra de billing_by_cost_center), ordenados pela métrica pedida.
 */
export async function buildCostCenterRanking(input: {
  readonly tenantId: string;
  readonly monthKey: string;
  readonly metric: RankingMetric;
  readonly now?: Date;
  readonly deps: Pick<AdvisorAgentToolDependencies, 'cashFlow' | 'costCenters'>;
}) {
  const { tenantId, monthKey, metric, now, deps } = input;
  const active = (await deps.costCenters.listByTenant(tenantId)).filter((row) => row.active);
  const centers = active.slice(0, AGENT_RANKING_MAX_COST_CENTERS);
  const [companyFlow, rows] = await Promise.all([
    deps.cashFlow.getMonthlyCashFlow({ tenantId, monthKey, now }),
    mapLimited(centers, RANKING_CONCURRENCY, async (center) => {
      const flow = await deps.cashFlow.getMonthlyCashFlow({ tenantId, monthKey, now, costCenterId: center.id });
      const split = flow.costCenterCashSplit;
      return {
        name: center.name,
        billing: split ? monthlyBilling(flow) : null,
        expenses: split ? monthlyExpenses(flow) : null,
      };
    }),
  ]);
  const company = { billing: monthlyBilling(companyFlow), expenses: monthlyExpenses(companyFlow) };
  const ranked = [...rows].sort((left, right) => {
    const a = left[metric];
    const b = right[metric];
    if (a === null || b === null) {
      return a === null ? (b === null ? 0 : 1) : -1;
    }
    return b.comparedTo(a);
  });
  return {
    status: 'OK',
    monthKey,
    sortedBy: metric,
    company: { billing: amount(company.billing), expenses: amount(company.expenses) },
    costCenters: ranked.map((row) => ({
      name: row.name,
      billing: amount(row.billing),
      billingShareOfCompany: row.billing === null ? null : share(row.billing, company.billing),
      expenses: amount(row.expenses),
      expensesShareOfCompany: row.expenses === null ? null : share(row.expenses, company.expenses),
      billingMinusExpenses:
        row.billing !== null && row.expenses !== null ? amount(row.billing.sub(row.expenses)) : null,
    })),
    omittedCostCenters: active.length - centers.length,
    note: 'billing = card Faturamento e expenses = card Despesas de cada unidade no mês. billingMinusExpenses NÃO é lucro. null = indisponível (nunca zero). A soma das unidades pode diferir do total da empresa por lançamentos sem centro ou rateados.',
  };
}

function average(values: readonly (Prisma.Decimal | null)[]): { value: Prisma.Decimal | null; months: number } {
  const present = values.filter((value): value is Prisma.Decimal => value !== null);
  if (present.length === 0) {
    return { value: null, months: 0 };
  }
  const sum = present.reduce((acc, value) => acc.add(value), new Prisma.Decimal(0));
  return { value: sum.div(present.length).toDecimalPlaces(2), months: present.length };
}

/** Indicadores do consultor: médias de meses fechados + saldo oficial + fôlego (ADR-053). */
export async function buildConsultantIndicators(input: {
  readonly tenantId: string;
  readonly months: number;
  readonly now?: Date;
  readonly deps: Pick<AdvisorAgentToolDependencies, 'cashFlow' | 'bankBalance'>;
}) {
  const { tenantId, months, deps } = input;
  const now = input.now ?? new Date();
  const currentMonthKey = civilMonthKey(civilTodayInSaoPaulo(now));
  const keys = Array.from({ length: months }, (_, index) => shiftCivilMonthKey(currentMonthKey, index - months));
  const [flows, balance] = await Promise.all([
    Promise.all(keys.map((monthKey) => deps.cashFlow.getMonthlyCashFlow({ tenantId, monthKey, now }))),
    deps.bankBalance === undefined ? Promise.resolve(null) : deps.bankBalance({ tenantId, now }).catch(() => null),
  ]);
  const billing = average(flows.map((flow) => monthlyBilling(flow)));
  const expenses = average(flows.map((flow) => monthlyExpenses(flow)));
  const inflows = average(flows.map((flow) => flow.realized.inflows));
  const outflows = average(flows.map((flow) => flow.realized.outflows));
  const cashResult = average(flows.map((flow) => flow.realized.result));
  const lastFlow = flows[flows.length - 1];
  const lastBilling = lastFlow === undefined ? null : monthlyBilling(lastFlow);
  const runway =
    balance !== null && outflows.value !== null && outflows.value.greaterThan(0)
      ? balance.balance.div(outflows.value).toDecimalPlaces(1).toString()
      : null;
  return {
    status: 'OK',
    window: { fromMonthKey: keys[0], toMonthKey: keys[keys.length - 1], closedMonths: months },
    averages: {
      billing: amount(billing.value),
      expenses: amount(expenses.value),
      realizedInflows: amount(inflows.value),
      realizedOutflows: amount(outflows.value),
      cashResult: amount(cashResult.value),
      billingMinusExpenses:
        billing.value !== null && expenses.value !== null ? amount(billing.value.sub(expenses.value)) : null,
      monthsWithData: Math.min(billing.months, expenses.months),
    },
    lastClosedMonth: {
      monthKey: keys[keys.length - 1],
      billing: amount(lastBilling),
      billingVsAveragePercent:
        lastBilling !== null && billing.value !== null && !billing.value.isZero()
          ? lastBilling.sub(billing.value).div(billing.value).mul(100).toDecimalPlaces(1).toString()
          : null,
    },
    bankBalance:
      balance === null
        ? null
        : { date: balance.date.toISOString().slice(0, 10), balance: balance.balance.toString(), coverage: balance.coverage },
    cashRunwayMonths: runway,
    // Tabela da seção 5.1 da base do consultor (aqui sobre a média de saídas, que é conservadora).
    reserveStatus:
      runway === null
        ? null
        : Number(runway) < 1
          ? 'CRITICA: menos de 1 mês, suspender retiradas extras e gastos não essenciais'
          : Number(runway) < 3
            ? 'ATENCAO: 1 a 3 meses, direcionar parte da sobra para a reserva'
            : Number(runway) <= 6
              ? 'SAUDAVEL: 3 a 6 meses'
              : 'EXCEDENTE: acima de 6 meses, avaliar investir o excedente ou distribuir',
    notes: [
      'billingMinusExpenses e cashResult NÃO são lucro.',
      'cashRunwayMonths = saldo bancário oficial ÷ média mensal de saídas realizadas; null = indisponível.',
    ],
  };
}

class AgentToolInputError extends Error {}

function readMonthKey(raw: unknown, field: string): string {
  if (typeof raw !== 'string' || !isValidMonthKey(raw.trim())) {
    throw new AgentToolInputError(`${field} deve ser YYYY-MM válido.`);
  }
  return raw.trim();
}

function readMonths(raw: unknown, fallback: number | null): number {
  if (raw === undefined && fallback !== null) {
    return fallback;
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > AGENT_SERIES_MAX_MONTHS) {
    throw new AgentToolInputError(`months deve ser inteiro entre 1 e ${AGENT_SERIES_MAX_MONTHS}.`);
  }
  return raw;
}

function readText(raw: unknown, field: string): string {
  if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 120) {
    throw new AgentToolInputError(`${field} é obrigatório.`);
  }
  return raw.trim();
}

const EXTRA_NAMES = new Set(AGENT_EXTRA_TOOLS.map((tool) => tool.name));

/**
 * Executor do agente: tools legadas homologadas + tools de resumo/série/posição.
 * Erros viram resultado ok=false para o modelo se corrigir, nunca exceção.
 */
export function createAdvisorAgentToolExecutor(input: {
  readonly base?: AdvisorAnalyticalToolExecutor;
  readonly deps: AdvisorAgentToolDependencies;
}): AdvisorAnalyticalToolExecutor {
  const { deps } = input;
  return {
    tools: [...(input.base?.tools ?? []), ...AGENT_EXTRA_TOOLS],
    async execute(request) {
      const { call } = request;
      if (!EXTRA_NAMES.has(call.name)) {
        if (input.base === undefined) {
          return failure(call.id, call.name, 'Tool desconhecida.');
        }
        return input.base.execute(request);
      }
      const tenantId = request.tenantId.trim();
      if (tenantId === '') {
        return failure(call.id, call.name, 'Tenant ausente no runtime.');
      }
      try {
        const args = call.arguments;
        let payload: unknown;
        let cardinality = 1;
        if (call.name === AGENT_MONTH_SUMMARY_TOOL_NAME) {
          const monthKey = readMonthKey(args.monthKey, 'monthKey');
          const flow = await deps.cashFlow.getMonthlyCashFlow({ tenantId, monthKey, now: request.now });
          payload = { status: 'OK', ...summarizeAgentMonth(flow) };
        } else if (call.name === AGENT_MONTH_SERIES_TOOL_NAME) {
          const endMonthKey = readMonthKey(args.endMonthKey, 'endMonthKey');
          const months = readMonths(args.months, null);
          const keys = Array.from({ length: months }, (_, index) =>
            shiftCivilMonthKey(endMonthKey, index - months + 1),
          );
          const flows = await Promise.all(
            keys.map((monthKey) => deps.cashFlow.getMonthlyCashFlow({ tenantId, monthKey, now: request.now })),
          );
          payload = { status: 'OK', months: flows.map((flow) => summarizeAgentMonth(flow)) };
          cardinality = flows.length;
        } else if (call.name === AGENT_CURRENT_POSITION_TOOL_NAME) {
          const snapshot = await deps.analytics.getFinancialStockSnapshot({ tenantId, now: request.now });
          payload = serializeCurrentSnapshotViaUniversal(snapshot);
        } else if (call.name === AGENT_LIST_COST_CENTERS_TOOL_NAME) {
          const rows = await deps.costCenters.listByTenant(tenantId);
          payload = {
            status: 'OK',
            costCenters: rows.map((row) => ({ name: row.name, code: row.code, active: row.active })),
          };
          cardinality = rows.length;
        } else if (call.name === AGENT_COST_CENTER_RANKING_TOOL_NAME) {
          const monthKey = readMonthKey(args.monthKey, 'monthKey');
          const metric = args.metric === undefined ? 'billing' : args.metric;
          if (!(RANKING_METRICS as readonly unknown[]).includes(metric)) {
            throw new AgentToolInputError('metric deve ser billing ou expenses.');
          }
          const ranking = await buildCostCenterRanking({
            tenantId,
            monthKey,
            metric: metric as RankingMetric,
            now: request.now,
            deps,
          });
          payload = ranking;
          cardinality = ranking.costCenters.length;
        } else if (call.name === AGENT_CONSULTANT_INDICATORS_TOOL_NAME) {
          const months = args.months === undefined ? 6 : args.months;
          if (!(INDICATOR_WINDOWS as readonly unknown[]).includes(months)) {
            throw new AgentToolInputError('months deve ser 3, 6 ou 12.');
          }
          payload = await buildConsultantIndicators({ tenantId, months: months as number, now: request.now, deps });
        } else {
          const costCenterQuery = readText(args.costCenterQuery, 'costCenterQuery');
          const monthKey = readMonthKey(args.monthKey, 'monthKey');
          const months = readMonths(args.months, 1);
          const query =
            months === 1
              ? buildBillingCostCenterMonthQuery({ monthKey, costCenterQuery })
              : buildBillingCostCenterSeriesQuery({ endMonthKey: monthKey, count: months, costCenterQuery });
          const outcome = await executeAnalyticalQuery({
            query,
            runtime: {
              tenantId,
              now: request.now,
              planningCashFlow: deps.cashFlow,
              costCenters: deps.costCenters,
            },
          });
          if (!outcome.ok) {
            return failure(call.id, call.name, outcome.message);
          }
          payload = outcome.legacyFact;
        }
        return {
          id: call.id,
          name: call.name,
          ok: true,
          content: JSON.stringify(payload),
          resultCardinality: cardinality,
        };
      } catch (error) {
        const message =
          error instanceof AgentToolInputError ? error.message : 'Não consegui consultar esse dado agora.';
        return failure(call.id, call.name, message);
      }
    },
  };
}

function failure(id: string, name: string, message: string): AdvisorAnalyticalToolResult {
  return {
    id,
    name,
    ok: false,
    content: JSON.stringify({ status: 'UNAVAILABLE', message }),
    resultCardinality: 0,
  };
}
