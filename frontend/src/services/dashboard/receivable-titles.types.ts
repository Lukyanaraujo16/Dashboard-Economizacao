export type DashboardReceivableTitlesScope = 'month' | 'overdue_global';
export type DashboardReceivableTitleSituation = 'OVERDUE' | 'DUE_TODAY' | 'UPCOMING';
export type DashboardReceivableTitlesSort = 'dueDate' | 'overdueDays' | 'unpaid' | 'customer';
export type DashboardReceivableTitlesOrder = 'asc' | 'desc';

export type DashboardReceivableTitleItem = {
  readonly id: string;
  readonly externalId: string;
  readonly customerName: string | null;
  readonly description: string | null;
  readonly dueDate: string;
  readonly situation: DashboardReceivableTitleSituation;
  readonly overdueDays: number | null;
  /** Valor original do título inteiro. */
  readonly total: string;
  /** Valor pago do título inteiro. */
  readonly paid: string;
  /** Saldo no recorte (parte do centro de custo quando amountBasis = COST_CENTER_SHARE). */
  readonly unpaid: string;
  readonly partiallyPaid: boolean;
  readonly categoryNames: readonly string[];
};

export type DashboardReceivableTitlesSituationSummary = {
  readonly count: number;
  readonly amount: string;
};

export type DashboardReceivableTitlesDelinquencyEquivalence =
  | 'EQUIVALENT'
  | 'NOT_PROVEN'
  | 'NOT_APPLICABLE';

/** GET /dashboard/receivables/titles — títulos de "A receber" (month) ou "Vencido agora" (overdue_global). */
export type DashboardReceivableTitlesResponse = {
  readonly today: string;
  readonly scope: DashboardReceivableTitlesScope;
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
    readonly delinquencyRate: DashboardReceivableTitlesDelinquencyEquivalence | null;
  } | null;
  readonly sort: DashboardReceivableTitlesSort;
  readonly order: DashboardReceivableTitlesOrder;
  readonly data: readonly DashboardReceivableTitleItem[];
  readonly pagination: {
    readonly limit: number;
    readonly nextCursor: string | null;
    readonly hasMore: boolean;
  };
};

export type DashboardReceivableTitlesFailureKind =
  | 'unauthenticated'
  | 'forbidden'
  | 'unavailable'
  | 'invalid_response';

export class DashboardReceivableTitlesRequestError extends Error {
  readonly kind: DashboardReceivableTitlesFailureKind;
  readonly httpStatus?: number;
  readonly code?: string;
  readonly requestId?: string;

  constructor(
    kind: DashboardReceivableTitlesFailureKind,
    message: string,
    options?: {
      readonly httpStatus?: number;
      readonly code?: string;
      readonly requestId?: string;
      readonly cause?: unknown;
    },
  ) {
    super(message, options);
    this.name = 'DashboardReceivableTitlesRequestError';
    this.kind = kind;
    this.httpStatus = options?.httpStatus;
    this.code = options?.code;
    this.requestId = options?.requestId;
  }
}
