import type { ReceivableTitles } from '../../analytics/services/receivable-titles.service.js';
import type { DashboardReceivableTitlesResponse } from '../domain/types.js';
import { serializeCivilDate, serializeDecimal } from './to-dashboard-overview-response.js';

export function toDashboardReceivableTitlesResponse(
  titles: ReceivableTitles,
  limit: number,
): DashboardReceivableTitlesResponse {
  const summary = titles.summary;
  return {
    today: serializeCivilDate(titles.today),
    scope: titles.scope,
    monthKey: titles.monthKey,
    available: titles.available,
    amountBasis: titles.amountBasis,
    summary:
      summary === null
        ? null
        : {
            count: summary.count,
            amount: serializeDecimal(summary.amount),
            overdue: { count: summary.overdue.count, amount: serializeDecimal(summary.overdue.amount) },
            dueToday: { count: summary.dueToday.count, amount: serializeDecimal(summary.dueToday.amount) },
            upcoming: { count: summary.upcoming.count, amount: serializeDecimal(summary.upcoming.amount) },
          },
    filtered:
      titles.filtered === null
        ? null
        : { count: titles.filtered.count, amount: serializeDecimal(titles.filtered.amount) },
    reconciliation:
      titles.reconciliation === null
        ? null
        : {
            indicator: titles.reconciliation.indicator,
            indicatorAmount: serializeDecimal(titles.reconciliation.indicatorAmount),
            listedAmount: serializeDecimal(titles.reconciliation.listedAmount),
            matches: titles.reconciliation.matches,
            delinquencyRate: titles.reconciliation.delinquencyRate,
          },
    sort: titles.sort,
    order: titles.order,
    data: titles.items.map((item) => ({
      id: item.id,
      externalId: item.externalId,
      customerName: item.customerName,
      description: item.description,
      dueDate: serializeCivilDate(item.dueDate),
      situation: item.situation,
      overdueDays: item.overdueDays,
      total: serializeDecimal(item.total),
      paid: serializeDecimal(item.paid),
      unpaid: serializeDecimal(item.unpaid),
      partiallyPaid: item.partiallyPaid,
      categoryNames: [...item.categoryNames],
    })),
    pagination: { limit, nextCursor: titles.nextCursor, hasMore: titles.hasMore },
  };
}
