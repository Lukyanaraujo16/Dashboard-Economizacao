import { Prisma } from '../../../generated/prisma/client.js';
import type { CostCenterAllocationReadRepository } from '../../finance/repositories/cost-center-allocation-read.repository.js';
import type { FinancialCategoryReadRepository } from '../../finance/repositories/financial-category-read.repository.js';
import type { PartyReadRepository } from '../../finance/repositories/party-read.repository.js';
import type { ReceivableReadRepository } from '../../finance/repositories/receivable-read.repository.js';
import { assertTenantId } from '../../finance/repositories/read-query.js';
import { civilTodayInSaoPaulo } from '../domain/analytical-timezone.js';
import { collectCashCategoryExternalIds } from '../domain/cash-realized-category-composition.js';
import { civilMonthBounds, civilMonthBoundsFromKey, civilMonthKey } from '../domain/civil-calendar.js';
import type { DashboardCategoryFilter } from '../domain/dashboard-home-filters.js';
import { accumulatePayableOverdue } from '../domain/expected-open-payables.js';
import { accumulateReceivableOverdue } from '../domain/expected-open-receivables.js';
import { resolveReceivableCategoryNames } from '../domain/expected-receivable-details.js';
import type { InstallmentDueSituation } from '../domain/installment-due-situation.js';
import type { CashCostCenterAllocationSource } from '../domain/monthly-cash-flow.js';
import { selectPendingStockInstallments } from '../domain/pending-installment-stock.js';
import {
  paginateReceivableTitles,
  receivableTitlesFingerprint,
  toReceivableTitleRows,
  type ReceivableTitleRow,
  type ReceivableTitleSource,
  type ReceivableTitlesOrder,
  type ReceivableTitlesScope,
  type ReceivableTitlesSort,
  type ReceivableTitlesSummary,
} from '../domain/receivable-titles.js';

/**
 * Indicador oficial ao qual a listagem reconcilia:
 * - RECEIVABLE_OPEN_STOCK_MONTH = `stock.receivables.open` (card "A receber");
 * - RECEIVABLE_OVERDUE_GLOBAL = `overdue.receivables` ("Vencido agora").
 */
export type ReceivableTitlesIndicator = 'RECEIVABLE_OPEN_STOCK_MONTH' | 'RECEIVABLE_OVERDUE_GLOBAL';

/**
 * Equivalência do total vencido listado com o numerador da Taxa D1 (`/dashboard/overview`).
 * - EQUIVALENT: mesmo conjunto e mesmos valores;
 * - NOT_PROVEN: centro de custo com pagamento parcial ou valor alocado ≠ saldo do recorte
 *   (a taxa usa o valor alocado como exposição — divergência documentada, fórmula preservada);
 * - NOT_APPLICABLE: filtro de categoria (a taxa não aceita categoria).
 */
export type DelinquencyRateEquivalence = 'EQUIVALENT' | 'NOT_PROVEN' | 'NOT_APPLICABLE';

export type GetReceivableTitlesInput = {
  readonly tenantId: string;
  readonly scope: ReceivableTitlesScope;
  /** Só para scope=month. Ausente = mês corrente em America/Sao_Paulo. */
  readonly monthKey?: string;
  readonly costCenterId?: string;
  readonly categoryFilter?: DashboardCategoryFilter;
  readonly dueSituations: readonly InstallmentDueSituation[];
  readonly query: string | null;
  readonly sort: ReceivableTitlesSort;
  readonly order: ReceivableTitlesOrder;
  readonly limit: number;
  readonly cursor: string | null;
  readonly now?: Date;
  readonly integrationId?: string;
};

export type ReceivableTitleItem = Omit<ReceivableTitleRow, 'categoryExternalIds'> & {
  readonly categoryNames: readonly string[];
};

export type ReceivableTitles = {
  readonly tenantId: string;
  readonly scope: ReceivableTitlesScope;
  readonly monthKey: string | null;
  readonly today: Date;
  /** false nos mesmos casos em que o indicador correspondente vem null. */
  readonly available: boolean;
  /** Com centro de custo, `unpaid` é a parte do centro; `total`/`paid` são do título inteiro. */
  readonly amountBasis: 'INSTALLMENT' | 'COST_CENTER_SHARE';
  readonly summary: ReceivableTitlesSummary | null;
  readonly filtered: { readonly count: number; readonly amount: Prisma.Decimal } | null;
  readonly reconciliation: {
    readonly indicator: ReceivableTitlesIndicator;
    readonly indicatorAmount: Prisma.Decimal;
    readonly listedAmount: Prisma.Decimal;
    readonly matches: boolean;
    readonly delinquencyRate: DelinquencyRateEquivalence | null;
  } | null;
  readonly items: readonly ReceivableTitleItem[];
  readonly sort: ReceivableTitlesSort;
  readonly order: ReceivableTitlesOrder;
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
};

export type ReceivableTitlesService = {
  getReceivableTitles(input: GetReceivableTitlesInput): Promise<ReceivableTitles>;
};

export type ReceivableTitlesServiceDependencies = {
  readonly receivables: ReceivableReadRepository;
  readonly categories: FinancialCategoryReadRepository;
  readonly parties: PartyReadRepository;
  readonly costCenterAllocations?: CostCenterAllocationReadRepository;
};

type Selection = {
  readonly available: boolean;
  readonly sources: readonly ReceivableTitleSource[];
  readonly indicator: ReceivableTitlesIndicator;
  readonly indicatorAmount: Prisma.Decimal;
};

export function createReceivableTitlesService(
  deps: ReceivableTitlesServiceDependencies,
): ReceivableTitlesService {
  return {
    async getReceivableTitles(input) {
      assertTenantId(input.tenantId);
      const tenantId = input.tenantId.trim();
      const scope = {
        tenantId,
        ...(input.integrationId !== undefined && input.integrationId.trim() !== ''
          ? { integrationId: input.integrationId }
          : {}),
      };
      const today = civilTodayInSaoPaulo(input.now ?? new Date());
      const bounds =
        input.scope === 'month' && input.monthKey
          ? civilMonthBoundsFromKey(input.monthKey)
          : civilMonthBounds(today);
      const monthKey = input.scope === 'month' ? (input.monthKey ?? civilMonthKey(bounds.from)) : null;
      const categoryFilter = input.categoryFilter ?? null;
      const costCenterId = input.costCenterId;
      const hasCostCenter = costCenterId !== undefined;

      const { receivableRows, payableRows } = await loadRows(deps, scope, costCenterId);

      const selection = select({
        scope: input.scope,
        receivableRows,
        payableRows,
        today,
        from: bounds.from,
        to: bounds.to,
        categoryFilter,
        hasCostCenter,
      });

      const amountBasis = hasCostCenter ? 'COST_CENTER_SHARE' : 'INSTALLMENT';
      const emptyPage = {
        summary: null,
        filtered: null,
        reconciliation: null,
        items: [],
        nextCursor: null,
        hasMore: false,
      };
      if (!selection.available) {
        return {
          tenantId,
          scope: input.scope,
          monthKey,
          today,
          available: false,
          amountBasis,
          sort: input.sort,
          order: input.order,
          ...emptyPage,
        };
      }

      const partyIds = selection.sources
        .map((source) => source.installment.partyId)
        .filter((id): id is string => id !== null);
      const partyNames = await deps.parties.findNamesByIds(scope, partyIds);
      const rows = toReceivableTitleRows({ sources: selection.sources, today, partyNames });

      const page = paginateReceivableTitles(rows, {
        dueSituations: input.dueSituations,
        query: input.query,
        sort: input.sort,
        order: input.order,
        limit: input.limit,
        cursor: input.cursor,
        fingerprint: receivableTitlesFingerprint([
          tenantId,
          input.scope,
          monthKey,
          costCenterId ?? null,
          categoryFilter?.externalId ?? null,
        ]),
      });

      // Catálogo só das categorias da página (evita ler o catálogo inteiro).
      const categoryIds = collectCashCategoryExternalIds(page.items);
      const categories =
        categoryIds.length === 0
          ? []
          : await deps.categories.findByTenantAndExternalIds({ ...scope, externalIds: categoryIds });
      const catalog = new Map(categories.map((row) => [row.externalId, row]));

      return {
        tenantId,
        scope: input.scope,
        monthKey,
        today,
        available: true,
        amountBasis,
        summary: page.summary,
        filtered: page.filtered,
        reconciliation: {
          indicator: selection.indicator,
          indicatorAmount: selection.indicatorAmount,
          listedAmount: page.summary.amount,
          matches: page.summary.amount.equals(selection.indicatorAmount),
          delinquencyRate:
            input.scope === 'overdue_global'
              ? delinquencyRateEquivalence({
                  hasCostCenter,
                  hasCategory: categoryFilter !== null,
                  receivableRows,
                  sources: selection.sources,
                  today,
                })
              : null,
        },
        items: page.items.map(({ categoryExternalIds, ...item }) => ({
          ...item,
          categoryNames: resolveReceivableCategoryNames(categoryExternalIds, catalog),
        })),
        sort: input.sort,
        order: input.order,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
      };
    },
  };
}

/** Mesma leitura do fluxo mensal: carteira ativa ou alocações confirmadas do centro. */
async function loadRows(
  deps: ReceivableTitlesServiceDependencies,
  scope: { readonly tenantId: string; readonly integrationId?: string },
  costCenterId: string | undefined,
): Promise<{
  readonly receivableRows: readonly CashCostCenterAllocationSource[];
  readonly payableRows: readonly CashCostCenterAllocationSource[];
}> {
  if (costCenterId === undefined) {
    const receivables = await deps.receivables.findActiveByTenant(scope);
    return {
      receivableRows: receivables.map((installment) => ({ amount: installment.unpaid, installment })),
      // Sem centro de custo o lado pagável nunca fica indisponível.
      payableRows: [],
    };
  }
  if (!deps.costCenterAllocations) {
    throw new Error('Repositório de alocações de centro de custo é obrigatório para filtrar por centro.');
  }
  const [receivableRows, payableRows] = await Promise.all([
    deps.costCenterAllocations.findActiveReceivableAllocations({ ...scope, costCenterId }),
    deps.costCenterAllocations.findActivePayableAllocations({ ...scope, costCenterId }),
  ]);
  return { receivableRows, payableRows };
}

/**
 * Usa os seletores oficiais do fluxo mensal. A disponibilidade replica o acoplamento
 * do indicador: `stock`/`overdue` vêm null quando qualquer lado (recebível ou pagável)
 * fica UNAVAILABLE (`monthly-cash-flow.ts`).
 */
function select(input: {
  readonly scope: ReceivableTitlesScope;
  readonly receivableRows: readonly CashCostCenterAllocationSource[];
  readonly payableRows: readonly CashCostCenterAllocationSource[];
  readonly today: Date;
  readonly from: Date;
  readonly to: Date;
  readonly categoryFilter: DashboardCategoryFilter | null;
  readonly hasCostCenter: boolean;
}): Selection {
  const common = {
    today: input.today,
    from: input.from,
    to: input.to,
    categoryFilter: input.categoryFilter,
    hasCostCenter: input.hasCostCenter,
  };

  if (input.scope === 'month') {
    const receivable = selectPendingStockInstallments({
      ...common,
      rows: input.receivableRows,
      expectedType: 'REVENUE',
    });
    const payable = selectPendingStockInstallments({
      ...common,
      rows: input.payableRows,
      expectedType: 'EXPENSE',
    });
    return {
      available: receivable.available && payable.available,
      sources: receivable.items,
      indicator: 'RECEIVABLE_OPEN_STOCK_MONTH',
      indicatorAmount: receivable.totals.open,
    };
  }

  const receivable = accumulateReceivableOverdue({ ...common, rows: input.receivableRows });
  const payable = accumulatePayableOverdue({ ...common, rows: input.payableRows });
  return {
    available: receivable.available && payable.available,
    sources: receivable.items,
    indicator: 'RECEIVABLE_OVERDUE_GLOBAL',
    indicatorAmount: receivable.overdue,
  };
}

/**
 * Compara (sem recalcular a taxa) o vencido listado com a exposição que a Taxa D1 usa
 * com centro de custo: valor alocado de cada título ativo vencido. Qualquer pagamento
 * parcial ou diferença entre alocação e saldo listado impede afirmar equivalência.
 */
function delinquencyRateEquivalence(input: {
  readonly hasCostCenter: boolean;
  readonly hasCategory: boolean;
  readonly receivableRows: readonly CashCostCenterAllocationSource[];
  readonly sources: readonly ReceivableTitleSource[];
  readonly today: Date;
}): DelinquencyRateEquivalence {
  if (input.hasCategory) {
    return 'NOT_APPLICABLE';
  }
  if (!input.hasCostCenter) {
    return 'EQUIVALENT';
  }
  const listed = new Map(input.sources.map((source) => [source.installment.id, source.amount]));
  for (const row of input.receivableRows) {
    // Mesma população da exposição: leitura já restrita a status ativo; alocação zerada não expõe.
    if (row.installment.dueDate.getTime() >= input.today.getTime() || !row.amount.greaterThan(0)) {
      continue;
    }
    if (row.installment.paid.greaterThan(0)) {
      return 'NOT_PROVEN';
    }
    const amount = listed.get(row.installment.id);
    if (amount === undefined || !amount.equals(row.amount)) {
      return 'NOT_PROVEN';
    }
  }
  return 'EQUIVALENT';
}
