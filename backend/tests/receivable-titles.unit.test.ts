import { describe, expect, it } from 'vitest';

import { Prisma } from '../src/generated/prisma/client.js';
import type { FinancialInstallmentReadRecord } from '../src/modules/finance/domain/types.js';
import {
  InvalidReceivableTitlesCursorError,
  defaultReceivableTitlesSort,
  paginateReceivableTitles,
  toReceivableTitleRows,
  type ReceivableTitleRow,
  type ReceivableTitlesPageRequest,
} from '../src/modules/analytics/domain/receivable-titles.js';

const TODAY = new Date('2026-11-12T00:00:00.000Z');

function record(input: {
  readonly id: string;
  readonly dueDate: string;
  readonly unpaid: string;
  readonly paid?: string;
  readonly partyId?: string | null;
  readonly description?: string | null;
  readonly status?: FinancialInstallmentReadRecord['status'];
}): FinancialInstallmentReadRecord {
  const unpaid = new Prisma.Decimal(input.unpaid);
  const paid = new Prisma.Decimal(input.paid ?? '0');
  return {
    id: input.id,
    tenantId: 't',
    integrationId: 'i',
    externalId: `ext-${input.id}`,
    description: input.description === undefined ? `Título ${input.id}` : input.description,
    dueDate: new Date(`${input.dueDate}T00:00:00.000Z`),
    competenceDate: null,
    upstreamCreatedAt: null,
    upstreamUpdatedAt: null,
    status: input.status ?? 'OPEN',
    upstreamStatus: null,
    total: unpaid.plus(paid),
    paid,
    unpaid,
    partyId: input.partyId === undefined ? `p-${input.id}` : input.partyId,
    categoryExternalIds: [],
    syncedAt: TODAY,
  };
}

function rowsOf(
  records: readonly FinancialInstallmentReadRecord[],
  names: Record<string, string> = {},
): ReceivableTitleRow[] {
  return toReceivableTitleRows({
    sources: records.map((installment) => ({ installment, amount: installment.unpaid })),
    today: TODAY,
    partyNames: new Map(Object.entries(names)),
  });
}

function request(overrides: Partial<ReceivableTitlesPageRequest> = {}): ReceivableTitlesPageRequest {
  return {
    dueSituations: [],
    query: null,
    sort: 'dueDate',
    order: 'asc',
    limit: 2,
    cursor: null,
    fingerprint: 'fp',
    ...overrides,
  };
}

function collectAll(rows: readonly ReceivableTitleRow[], base: ReceivableTitlesPageRequest) {
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 100; guard += 1) {
    const page = paginateReceivableTitles(rows, { ...base, cursor });
    seen.push(...page.items.map((item) => item.id));
    if (!page.hasMore) {
      expect(page.nextCursor).toBeNull();
      return seen;
    }
    cursor = page.nextCursor;
  }
  throw new Error('paginação não terminou');
}

describe('receivable titles — linhas', () => {
  it('deriva situação, dias de atraso, parcial e trata cliente/descrição ausentes', () => {
    const rows = rowsOf(
      [
        record({ id: 'a', dueDate: '2026-11-11', unpaid: '10' }),
        record({ id: 'b', dueDate: '2026-11-12', unpaid: '20', paid: '5', status: 'PARTIALLY_PAID' }),
        record({ id: 'c', dueDate: '2026-11-13', unpaid: '30', partyId: null, description: '  ' }),
        record({ id: 'd', dueDate: '2026-11-13', unpaid: '40' }),
      ],
      { 'p-a': 'Ana', 'p-b': 'Bruno', 'p-d': '   ' },
    );
    expect(rows.map((row) => [row.situation, row.overdueDays])).toEqual([
      ['OVERDUE', 1],
      ['DUE_TODAY', null],
      ['UPCOMING', null],
      ['UPCOMING', null],
    ]);
    expect(rows[1]!.partiallyPaid).toBe(true);
    expect(rows[1]!.total.toString()).toBe('25');
    expect(rows[1]!.paid.toString()).toBe('5');
    expect(rows[0]!.partiallyPaid).toBe(false);
    expect(rows[2]!.customerName).toBeNull();
    expect(rows[2]!.description).toBeNull();
    expect(rows[3]!.customerName).toBeNull();
  });
});

describe('receivable titles — paginação, filtros e totais', () => {
  const records = [
    record({ id: '1', dueDate: '2026-10-01', unpaid: '100.10' }),
    record({ id: '2', dueDate: '2026-11-01', unpaid: '200' }),
    record({ id: '3', dueDate: '2026-11-01', unpaid: '50' }),
    record({ id: '4', dueDate: '2026-11-12', unpaid: '0.05' }),
    record({ id: '5', dueDate: '2026-11-20', unpaid: '75' }),
    record({ id: '6', dueDate: '2026-11-20', unpaid: '75' }),
    record({ id: '7', dueDate: '2026-12-01', unpaid: '1', partyId: null }),
  ];
  const names = {
    'p-1': 'Érica Souza',
    'p-2': 'bruno lima',
    'p-3': 'Ana Paula',
    'p-4': 'Carlos',
    'p-5': 'Ana Paula',
    'p-6': 'Débora',
  };
  const rows = rowsOf(records, names);

  it('percorre todas as páginas sem lacunas nem duplicidades em cada ordenação', () => {
    const sorts = ['dueDate', 'overdueDays', 'unpaid', 'customer'] as const;
    for (const sort of sorts) {
      for (const order of ['asc', 'desc'] as const) {
        const ids = collectAll(rows, request({ sort, order, limit: 2 }));
        expect(new Set(ids).size).toBe(rows.length);
        expect(ids).toHaveLength(rows.length);
        const single = paginateReceivableTitles(rows, request({ sort, order, limit: 100 }));
        expect(ids).toEqual(single.items.map((item) => item.id));
      }
    }
  });

  it('ordena por valor com precisão decimal e desempata de forma determinística', () => {
    const page = paginateReceivableTitles(rows, request({ sort: 'unpaid', order: 'desc', limit: 100 }));
    expect(page.items.map((item) => item.id)).toEqual(['2', '1', '5', '6', '3', '7', '4']);
  });

  it('ordena por cliente sem acento/caixa e deixa cliente ausente por último', () => {
    const asc = paginateReceivableTitles(rows, request({ sort: 'customer', order: 'asc', limit: 100 }));
    expect(asc.items.map((item) => item.id)).toEqual(['3', '5', '2', '4', '6', '1', '7']);
    const desc = paginateReceivableTitles(rows, request({ sort: 'customer', order: 'desc', limit: 100 }));
    expect(desc.items.at(-1)!.id).toBe('7');
  });

  it('maiores atrasos primeiro no padrão do recorte global', () => {
    const defaults = defaultReceivableTitlesSort('overdue_global');
    expect(defaults).toEqual({ sort: 'overdueDays', order: 'desc' });
    const page = paginateReceivableTitles(rows, request({ ...defaults, limit: 3 }));
    expect(page.items.map((item) => item.id)).toEqual(['1', '2', '3']);
  });

  it('totais do recorte ignoram filtros; filtered reflete situação e busca', () => {
    const page = paginateReceivableTitles(
      rows,
      request({ dueSituations: ['UPCOMING'], query: 'ana', limit: 1 }),
    );
    expect(page.summary.count).toBe(7);
    expect(page.summary.amount.toString()).toBe('501.15');
    expect(page.summary.overdue.count).toBe(3);
    expect(page.summary.overdue.amount.toString()).toBe('350.1');
    expect(page.summary.dueToday.count).toBe(1);
    expect(page.summary.dueToday.amount.toString()).toBe('0.05');
    expect(page.summary.upcoming.count).toBe(3);
    expect(page.filtered.count).toBe(1);
    expect(page.filtered.amount.toString()).toBe('75');
    expect(page.items.map((item) => item.id)).toEqual(['5']);
    expect(page.hasMore).toBe(false);
  });

  it('busca por descrição e por cliente sem acento', () => {
    const byName = paginateReceivableTitles(rows, request({ query: 'ERICA', limit: 100 }));
    expect(byName.items.map((item) => item.id)).toEqual(['1']);
    const byDescription = paginateReceivableTitles(rows, request({ query: 'título 7', limit: 100 }));
    expect(byDescription.items.map((item) => item.id)).toEqual(['7']);
  });

  it('rejeita cursor adulterado ou de outro recorte/ordenação/busca', () => {
    const first = paginateReceivableTitles(rows, request());
    expect(first.nextCursor).not.toBeNull();
    const cursor = first.nextCursor!;
    expect(() => paginateReceivableTitles(rows, request({ cursor: 'xyz' }))).toThrow(
      InvalidReceivableTitlesCursorError,
    );
    expect(() => paginateReceivableTitles(rows, request({ cursor, fingerprint: 'outro' }))).toThrow(
      InvalidReceivableTitlesCursorError,
    );
    expect(() => paginateReceivableTitles(rows, request({ cursor, order: 'desc' }))).toThrow(
      InvalidReceivableTitlesCursorError,
    );
    expect(() => paginateReceivableTitles(rows, request({ cursor, query: 'ana' }))).toThrow(
      InvalidReceivableTitlesCursorError,
    );
    expect(paginateReceivableTitles(rows, request({ cursor })).items).toHaveLength(2);
  });

  it('keyset: título removido entre páginas não gera lacuna nem duplicidade', () => {
    const first = paginateReceivableTitles(rows, request({ limit: 3 }));
    const remaining = rows.filter((row) => row.id !== first.items[0]!.id && row.id !== '5');
    const second = paginateReceivableTitles(remaining, request({ limit: 100, cursor: first.nextCursor }));
    expect(second.items.map((item) => item.id)).toEqual(['4', '6', '7']);
  });
});
