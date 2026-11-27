import { createHash } from 'node:crypto';

import { Prisma } from '../../../generated/prisma/client.js';
import type { FinancialInstallmentReadRecord } from '../../finance/domain/types.js';
import {
  civilDaysOverdue,
  classifyInstallmentDueSituation,
  type InstallmentDueSituation,
} from './installment-due-situation.js';

/**
 * Listagem paginada dos títulos que compõem os indicadores de recebíveis (Marco D1).
 *
 * Não seleciona títulos nem calcula valores: recebe o resultado dos seletores
 * oficiais (`selectPendingStockInstallments` / `accumulateReceivableOverdue`) e
 * apenas filtra por situação/busca, ordena e pagina.
 */

export const RECEIVABLE_TITLES_SCOPES = ['month', 'overdue_global'] as const;
export type ReceivableTitlesScope = (typeof RECEIVABLE_TITLES_SCOPES)[number];

export const RECEIVABLE_TITLES_SORTS = ['dueDate', 'overdueDays', 'unpaid', 'customer'] as const;
export type ReceivableTitlesSort = (typeof RECEIVABLE_TITLES_SORTS)[number];

export type ReceivableTitlesOrder = 'asc' | 'desc';

export const RECEIVABLE_TITLES_DEFAULT_LIMIT = 50;
export const RECEIVABLE_TITLES_MAX_LIMIT = 100;
export const RECEIVABLE_TITLES_MAX_QUERY_LENGTH = 100;

const ZERO = new Prisma.Decimal(0);
const CURSOR_VERSION = 1;

/** Título já selecionado por um seletor oficial; `amount` é o valor do recorte. */
export type ReceivableTitleSource = {
  readonly installment: FinancialInstallmentReadRecord;
  readonly amount: Prisma.Decimal;
};

export type ReceivableTitleRow = {
  readonly id: string;
  readonly externalId: string;
  readonly customerName: string | null;
  readonly description: string | null;
  readonly dueDate: Date;
  readonly situation: InstallmentDueSituation;
  readonly overdueDays: number | null;
  readonly total: Prisma.Decimal;
  readonly paid: Prisma.Decimal;
  readonly unpaid: Prisma.Decimal;
  readonly partiallyPaid: boolean;
  readonly categoryExternalIds: readonly string[];
};

export type ReceivableTitlesSituationSummary = {
  readonly count: number;
  readonly amount: Prisma.Decimal;
};

export type ReceivableTitlesSummary = {
  readonly count: number;
  readonly amount: Prisma.Decimal;
  readonly overdue: ReceivableTitlesSituationSummary;
  readonly dueToday: ReceivableTitlesSituationSummary;
  readonly upcoming: ReceivableTitlesSituationSummary;
};

export type ReceivableTitlesPageRequest = {
  readonly dueSituations: readonly InstallmentDueSituation[];
  readonly query: string | null;
  readonly sort: ReceivableTitlesSort;
  readonly order: ReceivableTitlesOrder;
  readonly limit: number;
  readonly cursor: string | null;
  /** Identifica o recorte (escopo, mês, filtros); cursor de outro recorte é rejeitado. */
  readonly fingerprint: string;
};

export type ReceivableTitlesPage = {
  /** Recorte inteiro do indicador, antes de situação/busca e paginação. */
  readonly summary: ReceivableTitlesSummary;
  /** Conjunto após situação/busca, antes da paginação. */
  readonly filtered: { readonly count: number; readonly amount: Prisma.Decimal };
  readonly items: readonly ReceivableTitleRow[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
};

export class InvalidReceivableTitlesCursorError extends Error {
  constructor() {
    super('Cursor inválido para este recorte.');
    this.name = 'InvalidReceivableTitlesCursorError';
  }
}

export function defaultReceivableTitlesSort(scope: ReceivableTitlesScope): {
  readonly sort: ReceivableTitlesSort;
  readonly order: ReceivableTitlesOrder;
} {
  return scope === 'overdue_global'
    ? { sort: 'overdueDays', order: 'desc' }
    : { sort: 'dueDate', order: 'asc' };
}

export function toReceivableTitleRows(input: {
  readonly sources: readonly ReceivableTitleSource[];
  readonly today: Date;
  readonly partyNames: ReadonlyMap<string, string>;
}): ReceivableTitleRow[] {
  return input.sources.map(({ installment, amount }) => ({
    id: installment.id,
    externalId: installment.externalId,
    customerName: installment.partyId
      ? blankToNull(input.partyNames.get(installment.partyId) ?? null)
      : null,
    description: blankToNull(installment.description),
    dueDate: installment.dueDate,
    situation: classifyInstallmentDueSituation(installment.dueDate, input.today),
    overdueDays: civilDaysOverdue(installment.dueDate, input.today),
    total: installment.total,
    paid: installment.paid,
    unpaid: amount,
    partiallyPaid: installment.status === 'PARTIALLY_PAID' || installment.paid.greaterThan(0),
    categoryExternalIds: installment.categoryExternalIds,
  }));
}

export function summarizeReceivableTitles(rows: readonly ReceivableTitleRow[]): ReceivableTitlesSummary {
  const bucket = (situation: InstallmentDueSituation): ReceivableTitlesSituationSummary => {
    const inSituation = rows.filter((row) => row.situation === situation);
    return { count: inSituation.length, amount: sumAmounts(inSituation) };
  };
  return {
    count: rows.length,
    amount: sumAmounts(rows),
    overdue: bucket('OVERDUE'),
    dueToday: bucket('DUE_TODAY'),
    upcoming: bucket('UPCOMING'),
  };
}

export function paginateReceivableTitles(
  rows: readonly ReceivableTitleRow[],
  request: ReceivableTitlesPageRequest,
): ReceivableTitlesPage {
  const summary = summarizeReceivableTitles(rows);
  const needle = normalizeSearchText(request.query ?? '');
  const situations = new Set(request.dueSituations);

  const filtered = rows.filter(
    (row) =>
      (situations.size === 0 || situations.has(row.situation)) &&
      (needle === '' || matchesSearch(row, needle)),
  );

  const sorted = filtered
    .map((row) => ({ row, key: sortKeyOf(row, request.sort) }))
    .sort((left, right) => compareSortKeys(left.key, right.key, request.sort, request.order));

  let start = 0;
  if (request.cursor !== null) {
    const after = decodeCursor(request.cursor, request);
    // Keyset: primeiro item estritamente após a chave do cursor (sem lacunas nem duplicidades).
    start = sorted.findIndex(
      (entry) => compareSortKeys(entry.key, after, request.sort, request.order) > 0,
    );
    if (start === -1) {
      start = sorted.length;
    }
  }

  const page = sorted.slice(start, start + request.limit);
  const hasMore = start + request.limit < sorted.length;
  const last = page.at(-1);

  return {
    summary,
    filtered: { count: filtered.length, amount: sumAmounts(filtered) },
    items: page.map((entry) => entry.row),
    nextCursor: hasMore && last ? encodeCursor(last.key, request) : null,
    hasMore,
  };
}

/** Hash curto do recorte; o texto da busca não vai em claro no cursor. */
export function receivableTitlesFingerprint(parts: readonly (string | null)[]): string {
  return createHash('sha256')
    .update(parts.map((part) => part ?? '').join('\u0000'))
    .digest('base64url')
    .slice(0, 16);
}

export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLocaleLowerCase('pt-BR')
    .trim();
}

type SortKey = {
  /** Número, texto normalizado, decimal serializado ou null (cliente ausente). */
  readonly primary: number | string | null;
  readonly due: number;
  readonly externalId: string;
  readonly id: string;
};

function sortKeyOf(row: ReceivableTitleRow, sort: ReceivableTitlesSort): SortKey {
  const base = { due: row.dueDate.getTime(), externalId: row.externalId, id: row.id };
  switch (sort) {
    case 'dueDate':
      return { primary: base.due, ...base };
    case 'overdueDays':
      return { primary: row.overdueDays ?? 0, ...base };
    case 'unpaid':
      return { primary: row.unpaid.toString(), ...base };
    case 'customer':
      return {
        primary: row.customerName === null ? null : normalizeSearchText(row.customerName),
        ...base,
      };
  }
}

function comparePrimary(
  left: SortKey['primary'],
  right: SortKey['primary'],
  sort: ReceivableTitlesSort,
): number {
  if (sort === 'unpaid') {
    return new Prisma.Decimal(String(left)).comparedTo(new Prisma.Decimal(String(right)));
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  return compareText(String(left), String(right));
}

/**
 * Ordem total: campo escolhido (na direção pedida) e desempate fixo crescente
 * por vencimento, externalId e id. Cliente ausente fica sempre no fim.
 */
function compareSortKeys(
  left: SortKey,
  right: SortKey,
  sort: ReceivableTitlesSort,
  order: ReceivableTitlesOrder,
): number {
  if (sort === 'customer' && (left.primary === null) !== (right.primary === null)) {
    return left.primary === null ? 1 : -1;
  }
  if (left.primary !== null && right.primary !== null) {
    const primary = comparePrimary(left.primary, right.primary, sort);
    if (primary !== 0) {
      return order === 'asc' ? primary : -primary;
    }
  }
  if (left.due !== right.due) {
    return left.due - right.due;
  }
  const external = compareText(left.externalId, right.externalId);
  if (external !== 0) {
    return external;
  }
  return compareText(left.id, right.id);
}

/** Comparação por code unit: determinística, independente de locale. */
function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

type CursorPayload = {
  readonly v: number;
  readonly f: string;
  readonly s: ReceivableTitlesSort;
  readonly o: ReceivableTitlesOrder;
  readonly k: SortKey;
};

function cursorFingerprint(request: ReceivableTitlesPageRequest): string {
  return receivableTitlesFingerprint([
    request.fingerprint,
    [...request.dueSituations].sort().join(','),
    normalizeSearchText(request.query ?? ''),
  ]);
}

function encodeCursor(key: SortKey, request: ReceivableTitlesPageRequest): string {
  const payload: CursorPayload = {
    v: CURSOR_VERSION,
    f: cursorFingerprint(request),
    s: request.sort,
    o: request.order,
    k: key,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string, request: ReceivableTitlesPageRequest): SortKey {
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new InvalidReceivableTitlesCursorError();
  }
  if (!isCursorPayload(payload)) {
    throw new InvalidReceivableTitlesCursorError();
  }
  if (
    payload.v !== CURSOR_VERSION ||
    payload.f !== cursorFingerprint(request) ||
    payload.s !== request.sort ||
    payload.o !== request.order
  ) {
    throw new InvalidReceivableTitlesCursorError();
  }
  if (request.sort === 'unpaid' && !isDecimalText(payload.k.primary)) {
    throw new InvalidReceivableTitlesCursorError();
  }
  return payload.k;
}

function isCursorPayload(value: unknown): value is CursorPayload {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<CursorPayload>;
  const key = candidate.k as Partial<SortKey> | undefined;
  return (
    typeof candidate.v === 'number' &&
    typeof candidate.f === 'string' &&
    typeof candidate.s === 'string' &&
    typeof candidate.o === 'string' &&
    key !== null &&
    typeof key === 'object' &&
    (key.primary === null || typeof key.primary === 'number' || typeof key.primary === 'string') &&
    typeof key.due === 'number' &&
    Number.isFinite(key.due) &&
    typeof key.externalId === 'string' &&
    typeof key.id === 'string'
  );
}

function isDecimalText(value: unknown): boolean {
  return typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value);
}

function matchesSearch(row: ReceivableTitleRow, needle: string): boolean {
  return (
    (row.customerName !== null && normalizeSearchText(row.customerName).includes(needle)) ||
    (row.description !== null && normalizeSearchText(row.description).includes(needle))
  );
}

function sumAmounts(rows: readonly { readonly unpaid: Prisma.Decimal }[]): Prisma.Decimal {
  return rows.reduce((acc, row) => acc.plus(row.unpaid), ZERO);
}

function blankToNull(value: string | null): string | null {
  return value === null || value.trim() === '' ? null : value;
}
