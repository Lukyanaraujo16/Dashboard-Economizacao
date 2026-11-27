import { ValidationError } from '../../../shared/errors/application-error.js';
import {
  INSTALLMENT_DUE_SITUATIONS,
  isInstallmentDueSituation,
  type InstallmentDueSituation,
} from '../../analytics/domain/installment-due-situation.js';
import {
  RECEIVABLE_TITLES_DEFAULT_LIMIT,
  RECEIVABLE_TITLES_MAX_LIMIT,
  RECEIVABLE_TITLES_MAX_QUERY_LENGTH,
  RECEIVABLE_TITLES_SCOPES,
  RECEIVABLE_TITLES_SORTS,
  defaultReceivableTitlesSort,
  type ReceivableTitlesOrder,
  type ReceivableTitlesScope,
  type ReceivableTitlesSort,
} from '../../analytics/domain/receivable-titles.js';

/** Cabe a chave de cliente (nome até 255 caracteres, UTF-8) em base64url com folga. */
const MAX_CURSOR_LENGTH = 4096;

export type DashboardReceivableTitlesQuery = {
  readonly scope: ReceivableTitlesScope;
  readonly dueSituations: readonly InstallmentDueSituation[];
  readonly query: string | null;
  readonly sort: ReceivableTitlesSort;
  readonly order: ReceivableTitlesOrder;
  readonly limit: number;
  readonly cursor: string | null;
};

/**
 * Query de GET /dashboard/receivables/titles (sem month/costCenter/category,
 * lidos pelos parsers compartilhados do dashboard).
 *
 * - scope (obrigatório): month | overdue_global
 * - dueSituation: OVERDUE,DUE_TODAY,UPCOMING (CSV; ausente = todas). Não confundir
 *   com `situation` da Home (settled/open/overdue), que esta rota rejeita.
 * - q: busca em cliente e descrição (≤ 100 caracteres)
 * - sort: dueDate | overdueDays | unpaid | customer; order: asc | desc
 * - limit: 1..100 (padrão 50); cursor: opaco, devolvido em pagination.nextCursor
 */
export function parseDashboardReceivableTitlesQuery(query: unknown): DashboardReceivableTitlesQuery {
  const record =
    query !== null && typeof query === 'object' && !Array.isArray(query)
      ? (query as Record<string, unknown>)
      : {};

  if (record.situation !== undefined) {
    throw invalid('situation', 'unsupported', 'Use dueSituation (OVERDUE, DUE_TODAY, UPCOMING).');
  }

  const scopeRaw = optionalString(record, 'scope');
  if (scopeRaw === null || !(RECEIVABLE_TITLES_SCOPES as readonly string[]).includes(scopeRaw)) {
    throw invalid('scope', 'invalid_value', 'scope deve ser month ou overdue_global.');
  }
  const scope = scopeRaw as ReceivableTitlesScope;

  if (scope === 'overdue_global' && optionalString(record, 'month') !== null) {
    throw invalid('month', 'unsupported', 'month não se aplica a scope=overdue_global (carteira global).');
  }

  const dueSituations = parseDueSituations(optionalString(record, 'dueSituation'));

  const q = optionalString(record, 'q');
  if (q !== null && q.length > RECEIVABLE_TITLES_MAX_QUERY_LENGTH) {
    throw invalid('q', 'too_long', `q deve ter no máximo ${RECEIVABLE_TITLES_MAX_QUERY_LENGTH} caracteres.`);
  }

  const defaults = defaultReceivableTitlesSort(scope);
  const sortRaw = optionalString(record, 'sort');
  if (sortRaw !== null && !(RECEIVABLE_TITLES_SORTS as readonly string[]).includes(sortRaw)) {
    throw invalid('sort', 'invalid_value', 'sort deve ser dueDate, overdueDays, unpaid ou customer.');
  }
  const orderRaw = optionalString(record, 'order');
  if (orderRaw !== null && orderRaw !== 'asc' && orderRaw !== 'desc') {
    throw invalid('order', 'invalid_value', 'order deve ser asc ou desc.');
  }
  const sort = (sortRaw as ReceivableTitlesSort | null) ?? defaults.sort;
  const order =
    (orderRaw as ReceivableTitlesOrder | null) ?? (sortRaw === null ? defaults.order : 'asc');

  const limitRaw = optionalString(record, 'limit');
  let limit = RECEIVABLE_TITLES_DEFAULT_LIMIT;
  if (limitRaw !== null) {
    if (!/^\d+$/.test(limitRaw)) {
      throw invalidLimit();
    }
    limit = Number.parseInt(limitRaw, 10);
    if (limit < 1 || limit > RECEIVABLE_TITLES_MAX_LIMIT) {
      throw invalidLimit();
    }
  }

  const cursor = optionalString(record, 'cursor');
  if (cursor !== null && (cursor.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(cursor))) {
    throw invalid('cursor', 'invalid_value', 'cursor inválido.');
  }

  return { scope, dueSituations, query: q, sort, order, limit, cursor };
}

function parseDueSituations(raw: string | null): InstallmentDueSituation[] {
  if (raw === null) {
    return [];
  }
  const values = [...new Set(raw.split(',').map((value) => value.trim()).filter((value) => value !== ''))];
  if (values.length === 0 || !values.every(isInstallmentDueSituation)) {
    throw invalid(
      'dueSituation',
      'invalid_value',
      `dueSituation deve conter apenas ${INSTALLMENT_DUE_SITUATIONS.join(', ')}.`,
    );
  }
  return values as InstallmentDueSituation[];
}

function optionalString(record: Record<string, unknown>, field: string): string | null {
  const raw = record[field];
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw invalid(field, 'invalid_format', `${field} deve ocorrer uma única vez.`);
  }
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

function invalidLimit(): ValidationError {
  return invalid('limit', 'invalid_value', `limit deve ser um inteiro entre 1 e ${RECEIVABLE_TITLES_MAX_LIMIT}.`);
}

function invalid(field: string, issue: string, message: string): ValidationError {
  return new ValidationError(message, {
    httpStatus: 400,
    details: [{ field, issue }],
  });
}
