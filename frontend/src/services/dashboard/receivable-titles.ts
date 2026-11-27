import {
  dashboardReceivableTitlesPath,
  type DashboardReceivableTitlesPathOptions,
} from '../../lib/api-config';
import type {
  DashboardReceivableTitleItem,
  DashboardReceivableTitlesResponse,
  DashboardReceivableTitlesSituationSummary,
} from './receivable-titles.types';
import { DashboardReceivableTitlesRequestError } from './receivable-titles.types';

const FAILURE_MESSAGE = 'Não foi possível carregar os títulos.';

type ErrorEnvelope = {
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
    readonly requestId?: string;
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isSituation(value: unknown): value is DashboardReceivableTitleItem['situation'] {
  return value === 'OVERDUE' || value === 'DUE_TODAY' || value === 'UPCOMING';
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isSituationSummary(value: unknown): value is DashboardReceivableTitlesSituationSummary {
  return isRecord(value) && isCount(value.count) && typeof value.amount === 'string';
}

function isItem(value: unknown): value is DashboardReceivableTitleItem {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.externalId === 'string' &&
    isNullableString(value.customerName) &&
    isNullableString(value.description) &&
    typeof value.dueDate === 'string' &&
    isSituation(value.situation) &&
    (value.overdueDays === null || typeof value.overdueDays === 'number') &&
    typeof value.total === 'string' &&
    typeof value.paid === 'string' &&
    typeof value.unpaid === 'string' &&
    typeof value.partiallyPaid === 'boolean' &&
    Array.isArray(value.categoryNames) &&
    value.categoryNames.every((name) => typeof name === 'string')
  );
}

function isSummary(value: unknown): boolean {
  return (
    value === null ||
    (isRecord(value) &&
      isCount(value.count) &&
      typeof value.amount === 'string' &&
      isSituationSummary(value.overdue) &&
      isSituationSummary(value.dueToday) &&
      isSituationSummary(value.upcoming))
  );
}

function isReconciliation(value: unknown): boolean {
  return (
    value === null ||
    (isRecord(value) &&
      (value.indicator === 'RECEIVABLE_OPEN_STOCK_MONTH' ||
        value.indicator === 'RECEIVABLE_OVERDUE_GLOBAL') &&
      typeof value.indicatorAmount === 'string' &&
      typeof value.listedAmount === 'string' &&
      typeof value.matches === 'boolean' &&
      (value.delinquencyRate === null ||
        value.delinquencyRate === 'EQUIVALENT' ||
        value.delinquencyRate === 'NOT_PROVEN' ||
        value.delinquencyRate === 'NOT_APPLICABLE'))
  );
}

function isResponse(value: unknown): value is DashboardReceivableTitlesResponse {
  if (!isRecord(value) || !Array.isArray(value.data) || !isRecord(value.pagination)) {
    return false;
  }
  return (
    typeof value.today === 'string' &&
    (value.scope === 'month' || value.scope === 'overdue_global') &&
    isNullableString(value.monthKey) &&
    typeof value.available === 'boolean' &&
    (value.amountBasis === 'INSTALLMENT' || value.amountBasis === 'COST_CENTER_SHARE') &&
    isSummary(value.summary) &&
    (value.filtered === null ||
      (isRecord(value.filtered) && isCount(value.filtered.count) && typeof value.filtered.amount === 'string')) &&
    isReconciliation(value.reconciliation) &&
    typeof value.sort === 'string' &&
    (value.order === 'asc' || value.order === 'desc') &&
    value.data.every(isItem) &&
    isNullableString(value.pagination.nextCursor) &&
    typeof value.pagination.hasMore === 'boolean' &&
    typeof value.pagination.limit === 'number'
  );
}

async function readJsonBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function toFailure(response: Response, body: unknown): DashboardReceivableTitlesRequestError {
  const envelope = isRecord(body) ? (body as ErrorEnvelope) : undefined;
  const code = envelope?.error?.code;
  const requestId = envelope?.error?.requestId;
  const options = { httpStatus: response.status, code, requestId };

  if (response.status === 401 || code === 'UNAUTHENTICATED') {
    return new DashboardReceivableTitlesRequestError(
      'unauthenticated',
      'Sua sessão expirou. Faça login novamente.',
      options,
    );
  }
  if (response.status === 403 || code === 'FORBIDDEN') {
    return new DashboardReceivableTitlesRequestError(
      'forbidden',
      'Selecione uma empresa pelo modo suporte para visualizar esta Dashboard.',
      options,
    );
  }
  return new DashboardReceivableTitlesRequestError('unavailable', FAILURE_MESSAGE, options);
}

export async function getDashboardReceivableTitles(
  options: DashboardReceivableTitlesPathOptions,
  signal?: AbortSignal,
): Promise<DashboardReceivableTitlesResponse> {
  let response: Response;
  try {
    response = await fetch(dashboardReceivableTitlesPath(options), {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
      ...(signal ? { signal } : {}),
    });
  } catch (cause) {
    throw new DashboardReceivableTitlesRequestError('unavailable', FAILURE_MESSAGE, { cause });
  }

  const body = await readJsonBody(response);
  if (!response.ok) {
    throw toFailure(response, body);
  }
  if (!isResponse(body)) {
    throw new DashboardReceivableTitlesRequestError('invalid_response', FAILURE_MESSAGE, {
      httpStatus: response.status,
    });
  }
  return body;
}
