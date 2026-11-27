export type DashboardOverviewMoneySnapshot = {
  readonly open: string;
  readonly overdue: string;
  readonly upcoming: string;
};

export type DashboardOverviewDelinquency = {
  readonly overdueUnpaid: string;
  readonly openUnpaid: string;
  readonly rate: string | null;
};

export type DashboardOverviewIntegration = {
  readonly status: 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
  readonly lastSuccessfulSyncAt: string | null;
  readonly lastErrorCode: string | null;
};

export type DashboardOverviewResponse = {
  readonly today: string;
  readonly receivables: DashboardOverviewMoneySnapshot;
  readonly payables: DashboardOverviewMoneySnapshot;
  readonly delinquency: DashboardOverviewDelinquency;
  readonly integration: DashboardOverviewIntegration;
};

export const DASHBOARD_UPCOMING_ALLOWED_DAYS = [7, 15, 30] as const;

export type DashboardUpcomingDays = (typeof DASHBOARD_UPCOMING_ALLOWED_DAYS)[number];

export type DashboardUpcomingInstallmentStatus = 'OPEN' | 'OVERDUE' | 'PARTIALLY_PAID';

export type DashboardUpcomingItem = {
  readonly id: string;
  readonly dueDate: string;
  readonly unpaid: string;
  readonly status: DashboardUpcomingInstallmentStatus;
};

export type DashboardUpcomingSummary = {
  readonly receivable: string;
  readonly payable: string;
  readonly net: string;
};

export type DashboardUpcomingResponse = {
  readonly today: string;
  readonly nDays: DashboardUpcomingDays;
  readonly from: string;
  readonly to: string;
  readonly summary: DashboardUpcomingSummary;
  readonly receivables: { readonly items: readonly DashboardUpcomingItem[] };
  readonly payables: { readonly items: readonly DashboardUpcomingItem[] };
};

export type DashboardForecastBucket = {
  readonly key: string;
  readonly inflows: string;
  readonly outflows: string;
  readonly net: string;
};

export type DashboardCashFlowForecastResponse = {
  readonly today: string;
  readonly from: string;
  readonly to: string;
  readonly horizonDays: number;
  readonly buckets: readonly DashboardForecastBucket[];
};

export type DashboardExpenseCompositionKind = 'category' | 'other' | 'uncategorized' | 'imprecise';

export type DashboardExpenseCompositionItem = {
  readonly kind: DashboardExpenseCompositionKind;
  readonly name: string;
  readonly amount: string;
  readonly percentage: string;
};

export type DashboardExpenseCompositionResponse = {
  readonly today: string;
  readonly payables: {
    readonly total: string;
    readonly classified: string;
    readonly uncategorized: string;
    readonly imprecise: string;
    readonly coverageRate: string | null;
    readonly items: readonly DashboardExpenseCompositionItem[];
  };
};

export type DashboardReceivableCompositionResponse = {
  readonly today: string;
  readonly receivables: {
    readonly total: string;
    readonly classified: string;
    readonly uncategorized: string;
    readonly imprecise: string;
    readonly coverageRate: string | null;
    readonly items: readonly DashboardExpenseCompositionItem[];
  };
};

export type DashboardMonthlyRevenueCompositionItem = {
  readonly kind: DashboardExpenseCompositionKind;
  readonly name: string;
  readonly amount: string;
  /** null com `costCenterCashSplit: false` (PARCIAL). */
  readonly received: string | null;
  /** null com `costCenterCashSplit: false` (PARCIAL). */
  readonly outstanding: string | null;
  readonly percentage: string;
};

export type DashboardCompetenceDailyPoint = {
  readonly date: string;
  readonly amount: string;
  /** Σ paid snapshot; null com filtro de centro. */
  readonly received: string | null;
  /** Σ unpaid snapshot; null com filtro de centro. */
  readonly outstanding: string | null;
};

export type DashboardMonthlyRevenueResponse = {
  readonly today: string;
  readonly monthKey: string;
  readonly from: string;
  readonly to: string;
  /**
   * false = filtro por centro (totais via allocation.amount; cash split null).
   * Ausente/`true` = consolidado (comportamento histórico).
   */
  readonly costCenterCashSplit?: boolean;
  readonly receivables: {
    readonly total: string;
    readonly received: string | null;
    readonly outstanding: string | null;
    readonly overdue: string | null;
    readonly classified: string;
    readonly uncategorized: string;
    readonly imprecise: string;
    readonly coverageRate: string | null;
    readonly items: readonly DashboardMonthlyRevenueCompositionItem[];
    /** Dia = competenceDate; Σ total (ou allocation). Não é caixa. */
    readonly daily: readonly DashboardCompetenceDailyPoint[];
  };
};

export type DashboardMonthlyExpenseCompositionItem = {
  readonly kind: DashboardExpenseCompositionKind;
  readonly name: string;
  readonly amount: string;
  /** null com `costCenterCashSplit: false` (PARCIAL). */
  readonly paid: string | null;
  /** null com `costCenterCashSplit: false` (PARCIAL). */
  readonly outstanding: string | null;
  readonly percentage: string;
};

export type DashboardMonthlyExpenseResponse = {
  readonly today: string;
  readonly monthKey: string;
  readonly from: string;
  readonly to: string;
  readonly costCenterCashSplit?: boolean;
  readonly payables: {
    readonly total: string;
    readonly paid: string | null;
    readonly outstanding: string | null;
    readonly overdue: string | null;
    readonly classified: string;
    readonly uncategorized: string;
    readonly imprecise: string;
    readonly coverageRate: string | null;
    readonly items: readonly DashboardMonthlyExpenseCompositionItem[];
    /** Dia = competenceDate; Σ total (ou allocation). Não é caixa. */
    readonly daily: readonly DashboardCompetenceDailyPoint[];
  };
};

export type DashboardCostCenterItem = {
  readonly id: string;
  readonly name: string;
  readonly code: string | null;
  readonly active: boolean;
};

export type DashboardCostCentersResponse = {
  readonly items: readonly DashboardCostCenterItem[];
};

export type DashboardCategoryItem = {
  readonly id: string;
  readonly name: string;
  readonly type: 'REVENUE' | 'EXPENSE' | 'UNKNOWN';
};

export type DashboardCategoriesResponse = {
  readonly items: readonly DashboardCategoryItem[];
};

export type DashboardExecutiveInsightId =
  | 'revenue-expense-total'
  | 'revenue-expense-balance'
  | 'top-revenue-category'
  | 'top-expense-category'
  | 'expense-classification-gap';

export type DashboardExecutiveInsightsResponse = {
  readonly today: string;
  readonly monthKey: string;
  readonly from: string;
  readonly to: string;
  readonly insights: readonly {
    readonly id: DashboardExecutiveInsightId;
    readonly body: string;
  }[];
};

export type DashboardExpenseCeilingStatus =
  | 'NO_TARGET'
  | 'IN_PROGRESS'
  | 'CONTAINED'
  | 'ACHIEVED'
  | 'EXCEEDED'
  | 'PLANNED'
  | 'UNAVAILABLE';

/**
 * Teto mensal de gastos no escopo do teto: empresa (`costCenterId` null) ou centro de custo.
 * `monthlyExpenses` = realized.outflows + expected.payables. null = indisponível.
 * `consumedRate` já vem × 100.
 */
export type DashboardExpenseCeilingResponse = {
  readonly monthKey: string;
  /** null = teto geral da empresa. */
  readonly costCenterId: string | null;
  readonly ceiling: string | null;
  readonly monthlyExpenses: string | null;
  readonly consumedRate: string | null;
  readonly available: string | null;
  readonly exceeded: string | null;
  readonly status: DashboardExpenseCeilingStatus;
};

export type DashboardRevenueGoalStatus =
  | 'NO_TARGET'
  | 'IN_PROGRESS'
  | 'NOT_ACHIEVED'
  | 'ACHIEVED'
  | 'EXCEEDED'
  | 'PLANNED'
  /** Só com centro de custo: faturamento do centro indisponível (CC1.3). */
  | 'UNAVAILABLE';

export type DashboardRevenueGoalHistoryPoint = {
  readonly monthKey: string;
  /** null = competência sem meta cadastrada. */
  readonly target: string | null;
  /** null só com centro de custo e status UNAVAILABLE. */
  readonly actual: string | null;
  readonly achievementRate: string | null;
  readonly status: DashboardRevenueGoalStatus;
};

/**
 * Meta mensal de faturamento (F2 / CASH-4B). `actual` = MonthlyCashFlow.billing
 * (caixa) no escopo da meta: empresa (`costCenterId` null) ou centro de custo.
 * `achievementRate` já vem × 100.
 */
export type DashboardRevenueGoalResponse = {
  readonly monthKey: string;
  /** null = meta geral da empresa. */
  readonly costCenterId: string | null;
  readonly target: string | null;
  /** null só com centro de custo e status UNAVAILABLE. */
  readonly actual: string | null;
  readonly achievementRate: string | null;
  readonly remaining: string | null;
  readonly exceeded: string | null;
  readonly status: DashboardRevenueGoalStatus;
  readonly history: readonly DashboardRevenueGoalHistoryPoint[];
};

export type DashboardMonthEndCashPressureResponse = {
  readonly today: string;
  readonly monthKey: string;
  readonly from: string;
  readonly to: string;
  readonly summary: {
    readonly receivable: string;
    readonly payable: string;
    readonly net: string;
  };
};

/** Totais de caixa. null = costCenterCashSplit unavailable. */
export type DashboardMonthlyCashFlowMoney = {
  readonly inflows: string | null;
  readonly outflows: string | null;
  readonly result: string | null;
};

export type DashboardMonthlyCashFlowExpected = {
  readonly receivables: string | null;
  readonly payables: string | null;
  readonly result: string | null;
};

export type DashboardMonthlyCashFlowOverdue = {
  readonly receivables: string | null;
  readonly payables: string | null;
  readonly ofMonth: {
    readonly receivables: string | null;
    readonly payables: string | null;
  };
};

export type DashboardInstallmentPendingStock = {
  readonly open: string | null;
  readonly overdue: string | null;
  readonly dueToday: string | null;
  readonly upcoming: string | null;
};

export type DashboardInstallmentStockSituation = 'OVERDUE' | 'DUE_TODAY' | 'UPCOMING';

export type DashboardMonthlyCashFlowDailyRealizedPoint = {
  readonly date: string;
  readonly inflows: string | null;
  readonly outflows: string | null;
  readonly result: string | null;
};

export type DashboardMonthlyCashFlowDailyExpectedPoint = {
  readonly date: string;
  readonly receivables: string | null;
  readonly payables: string | null;
  readonly result: string | null;
};

/**
 * GET /dashboard/monthly-cash-flow (CASH-3B).
 * `billing` = monthlyBilling(flow) = realized.inflows + expected.receivables.
 * Vencido não entra. Monetário em string, como os demais GETs da Dashboard.
 * CASH-4C-CAT: `realizedByCategory` = composição D8 do caixa realizado.
 */
export type DashboardCashRealizedCategoryItem = {
  readonly kind: 'category' | 'other' | 'uncategorized' | 'imprecise';
  /** Identidade estável (externalId ou uncategorized/imprecise). */
  readonly key: string;
  readonly name: string;
  readonly amount: string;
  readonly percentage: string;
};

export type DashboardCashRealizedCategoryComposition = {
  readonly total: string;
  readonly classified: string;
  readonly uncategorized: string;
  readonly imprecise: string;
  readonly coverageRate: string | null;
  readonly items: readonly DashboardCashRealizedCategoryItem[];
};

export type DashboardMonthlyCashFlowResponse = {
  readonly today: string;
  readonly monthKey: string;
  readonly from: string;
  readonly to: string;
  readonly costCenterCashSplit: boolean;
  readonly billing: string | null;
  /** realized.outflows + expected.payables. null = indisponível. */
  readonly monthlyExpenses: string | null;
  readonly realized: DashboardMonthlyCashFlowMoney;
  readonly realizedByCategory: {
    readonly inflows: DashboardCashRealizedCategoryComposition | null;
    readonly outflows: DashboardCashRealizedCategoryComposition | null;
  };
  readonly expected: DashboardMonthlyCashFlowExpected;
  readonly overdue: DashboardMonthlyCashFlowOverdue;
  /** Pendências do mês selecionado (inclui vencidos do próprio mês). Não é `expected`. */
  readonly stock: {
    readonly receivables: DashboardInstallmentPendingStock;
    readonly payables: DashboardInstallmentPendingStock;
  };
  readonly coverage: string | null;
  readonly daily: {
    readonly realized: readonly DashboardMonthlyCashFlowDailyRealizedPoint[];
    readonly expected: readonly DashboardMonthlyCashFlowDailyExpectedPoint[];
  };
};

/**
 * GET /dashboard/cash-balance-history (Correção 08-C2).
 * Snapshots reais de saldo-atual; sem category/costCenter; sem ledger.
 */
export type DashboardCashBalanceCoverage = 'none' | 'partial' | 'available';

export type DashboardCashBalanceDailyPoint = {
  readonly date: string;
  readonly balance: string;
};

export type DashboardCashBalanceMonthlyPoint = {
  readonly monthKey: string;
  readonly balance: string;
};

export type DashboardCashBalanceHistoryResponse = {
  readonly today: string;
  readonly availableFrom: string | null;
  readonly availableTo: string | null;
  readonly pointCount: number;
  readonly accountsIncluded: number;
  readonly coverage: DashboardCashBalanceCoverage;
  readonly daily: readonly DashboardCashBalanceDailyPoint[];
  readonly monthly: readonly DashboardCashBalanceMonthlyPoint[];
};

/**
 * GET /dashboard/cash-movement-history (Correção 08-B).
 * Janela fixa de 12 meses civis terminando em `endMonth`.
 * Somente caixa realizado (occurredOn); sem expected / saldo bancário.
 */
export type DashboardCashMovementHistoryMonth = {
  readonly monthKey: string;
  readonly realized: DashboardMonthlyCashFlowMoney;
};

export type DashboardCashMovementHistoryResponse = {
  readonly today: string;
  readonly startMonth: string;
  readonly endMonth: string;
  readonly costCenterCashSplit: boolean;
  readonly months: readonly DashboardCashMovementHistoryMonth[];
};

/**
 * GET /dashboard/cash-expected-horizon — Previsto multi-mês à frente (âncora + horizon).
 * Mesma regra CASH-3B (`selectExpectedOpen*`); sem ledger/realizado.
 */
export type DashboardCashExpectedHorizonMoney = {
  readonly receivables: string | null;
  readonly payables: string | null;
  readonly result: string | null;
};

export type DashboardCashExpectedHorizonMonth = {
  readonly monthKey: string;
  readonly expected: DashboardCashExpectedHorizonMoney;
};

export type DashboardCashExpectedHorizonResponse = {
  readonly today: string;
  readonly startMonth: string;
  readonly endMonth: string;
  readonly horizon: 3 | 6 | 12;
  readonly costCenterCashSplit: boolean;
  readonly totals: DashboardCashExpectedHorizonMoney;
  readonly months: readonly DashboardCashExpectedHorizonMonth[];
  /** Camada nova — saldo oficial + overdue do 1º mês + expected. Não é `expected`. */
  readonly projection?: DashboardCashBankBalanceProjection;
};

export type DashboardProjectedBankBalanceUnavailableReason =
  | 'FILTERED'
  | 'NOT_CURRENT_MONTH'
  | 'NO_BASE'
  | 'EXPECTED_UNAVAILABLE';

export type DashboardCashBankBalanceProjectionBase = {
  readonly date: string;
  readonly balance: string;
  readonly coverage: DashboardCashBalanceCoverage;
};

export type DashboardCashBankBalanceProjectionMonth = {
  readonly monthKey: string;
  readonly overdueAdjustment: string | null;
  readonly expectedReceivables: string | null;
  readonly expectedPayables: string | null;
  readonly projectedBalance: string | null;
};

export type DashboardCashBankBalanceProjection = {
  readonly available: boolean;
  readonly unavailableReason: DashboardProjectedBankBalanceUnavailableReason | null;
  readonly base: DashboardCashBankBalanceProjectionBase | null;
  readonly months: readonly DashboardCashBankBalanceProjectionMonth[];
};

/** GET /dashboard/receivables/expected-details — itens do KPI A receber (lazy). */
export type DashboardExpectedReceivableDetailItem = {
  readonly id: string;
  readonly externalId: string;
  readonly dueDate: string;
  readonly amount: string;
  readonly description: string | null;
  readonly customerName: string | null;
  readonly categoryNames: readonly string[];
};

export type DashboardExpectedReceivableDetailsResponse = {
  readonly today: string;
  readonly monthKey: string;
  readonly from: string;
  readonly to: string;
  readonly available: boolean;
  readonly total: string | null;
  readonly items: readonly DashboardExpectedReceivableDetailItem[];
};

/** GET /dashboard/payables/expected-details — itens do KPI Contas a pagar (lazy). */
export type DashboardExpectedPayableDetailItem = {
  readonly id: string;
  readonly externalId: string;
  readonly dueDate: string;
  readonly amount: string;
  readonly description: string | null;
  readonly supplierName: string | null;
  readonly categoryNames: readonly string[];
};

export type DashboardExpectedPayableDetailsResponse = {
  readonly today: string;
  readonly monthKey: string;
  readonly from: string;
  readonly to: string;
  readonly available: boolean;
  readonly total: string | null;
  readonly items: readonly DashboardExpectedPayableDetailItem[];
};

export type DashboardReceivableStockDetailItem = DashboardExpectedReceivableDetailItem & {
  readonly situation: DashboardInstallmentStockSituation;
  readonly overdueDays: number | null;
};

export type DashboardPayableStockDetailItem = DashboardExpectedPayableDetailItem & {
  readonly situation: DashboardInstallmentStockSituation;
  readonly overdueDays: number | null;
};

export type DashboardReceivableStockDetailsResponse = {
  readonly today: string;
  readonly available: boolean;
  readonly total: string | null;
  readonly overdue: string | null;
  readonly dueToday: string | null;
  readonly upcoming: string | null;
  readonly items: readonly DashboardReceivableStockDetailItem[];
};

export type DashboardPayableStockDetailsResponse = {
  readonly today: string;
  readonly available: boolean;
  readonly total: string | null;
  readonly overdue: string | null;
  readonly dueToday: string | null;
  readonly upcoming: string | null;
  readonly items: readonly DashboardPayableStockDetailItem[];
};

/** GET /dashboard/receivables/titles — títulos que compõem "A receber" (month) ou "Vencido agora" (overdue_global). */
export type DashboardReceivableTitleItem = {
  readonly id: string;
  readonly externalId: string;
  readonly customerName: string | null;
  readonly description: string | null;
  readonly dueDate: string;
  readonly situation: DashboardInstallmentStockSituation;
  readonly overdueDays: number | null;
  /** Valor original do título (inteiro). */
  readonly total: string;
  /** Valor já pago do título (inteiro). */
  readonly paid: string;
  /** Saldo no recorte: unpaid do título ou parte do centro de custo (ver amountBasis). */
  readonly unpaid: string;
  readonly partiallyPaid: boolean;
  readonly categoryNames: readonly string[];
};

export type DashboardReceivableTitlesSituationSummary = {
  readonly count: number;
  readonly amount: string;
};

export type DashboardReceivableTitlesResponse = {
  readonly today: string;
  readonly scope: 'month' | 'overdue_global';
  readonly monthKey: string | null;
  readonly available: boolean;
  readonly amountBasis: 'INSTALLMENT' | 'COST_CENTER_SHARE';
  readonly summary: {
    readonly count: number;
    readonly amount: string;
    readonly overdue: DashboardReceivableTitlesSituationSummary;
    readonly dueToday: DashboardReceivableTitlesSituationSummary;
    readonly upcoming: DashboardReceivableTitlesSituationSummary;
  } | null;
  readonly filtered: { readonly count: number; readonly amount: string } | null;
  readonly reconciliation: {
    readonly indicator: 'RECEIVABLE_OPEN_STOCK_MONTH' | 'RECEIVABLE_OVERDUE_GLOBAL';
    readonly indicatorAmount: string;
    readonly listedAmount: string;
    readonly matches: boolean;
    readonly delinquencyRate: 'EQUIVALENT' | 'NOT_PROVEN' | 'NOT_APPLICABLE' | null;
  } | null;
  readonly sort: 'dueDate' | 'overdueDays' | 'unpaid' | 'customer';
  readonly order: 'asc' | 'desc';
  readonly data: readonly DashboardReceivableTitleItem[];
  readonly pagination: {
    readonly limit: number;
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
  };
};

/** GET /dashboard/cash-realized/details — detalhe lazy de baixas por categoryKey (12-B). */
export type DashboardCashRealizedDetailItem = {
  readonly settlementExternalId: string;
  readonly installmentExternalId: string;
  readonly installmentKind: 'RECEIVABLE' | 'PAYABLE';
  readonly occurredOn: string;
  readonly netAmount: string;
  readonly attributedAmount: string;
  readonly description: string | null;
  readonly partyName: string | null;
  readonly categoryNames: readonly string[];
  readonly categoryExternalIds: readonly string[];
  readonly categoryKey: string;
  readonly categoryKind: 'category' | 'other' | 'uncategorized' | 'imprecise';
  readonly categoryName: string;
};

export type DashboardCashRealizedDetailsResponse = {
  readonly today: string;
  readonly monthKey: string;
  readonly from: string;
  readonly to: string;
  readonly direction: 'inflows' | 'outflows';
  readonly categoryKey: string;
  readonly categoryKind: 'category' | 'other' | 'uncategorized' | 'imprecise' | null;
  readonly available: boolean;
  /** Σ attributedAmount de todos os itens da categoria (não só a página). */
  readonly total: string | null;
  readonly itemCount: number;
  readonly limit: number;
  readonly offset: number;
  readonly items: readonly DashboardCashRealizedDetailItem[];
};

export type DashboardCashRealizedDayCompleteness = 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE';

export type DashboardCashRealizedDayDetailItem = {
  readonly occurredOn: string;
  readonly attributedAmount: string;
  readonly partyName: string | null;
  readonly description: string | null;
  readonly displayLabel: string;
  readonly categoryNames: readonly string[];
  readonly costCenterLabel: string | null;
};

/** Explicação de um mês de caixa realizado. O total é o mês inteiro, mesmo com página parcial. */
export type DashboardCashRealizedMonthDetailsResponse = {
  readonly monthKey: string;
  readonly from: string;
  readonly to: string;
  readonly direction: 'inflows' | 'outflows';
  readonly completeness: DashboardCashRealizedDayCompleteness;
  readonly total: string | null;
  readonly returnedSum: string | null;
  readonly difference: string | null;
  readonly hasMore: boolean;
  readonly itemCount: number;
  readonly limit: number;
  readonly offset: number;
  readonly items: readonly DashboardCashRealizedDayDetailItem[];
};

/** Explicação de um ponto diário de caixa realizado. Completeness vem pronta do backend. */
export type DashboardCashRealizedDayDetailsResponse = {
  readonly date: string;
  readonly direction: 'inflows' | 'outflows';
  readonly completeness: DashboardCashRealizedDayCompleteness;
  readonly total: string | null;
  readonly returnedSum: string | null;
  readonly difference: string | null;
  readonly hasMore: boolean;
  readonly itemCount: number;
  readonly limit: number;
  readonly items: readonly DashboardCashRealizedDayDetailItem[];
};
