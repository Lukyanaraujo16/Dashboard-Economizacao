import { formatMoneyBrl, isDecimalZero } from '../../lib/format-money-brl';
import type {
  DashboardReceivableTitleItem,
  DashboardReceivableTitleSituation,
  DashboardReceivableTitlesOrder,
  DashboardReceivableTitlesResponse,
  DashboardReceivableTitlesScope,
  DashboardReceivableTitlesSort,
} from '../../services/dashboard/receivable-titles.types';
import { formatMonthKeyPtBr } from './dashboard-forecast-view';

export const RECEIVABLE_TITLES_PAGE_SIZE = 50;
export const RECEIVABLE_TITLE_CUSTOMER_FALLBACK = 'Cliente não identificado';
export const RECEIVABLE_TITLE_DESCRIPTION_FALLBACK = 'Sem descrição';
export const RECEIVABLE_TITLES_UNAVAILABLE_MESSAGE =
  'Detalhamento indisponível no filtro por centro de custo: há título parcialmente pago dividido entre centros.';

export type ReceivableTitlesTab = 'ALL' | DashboardReceivableTitleSituation;

export const RECEIVABLE_TITLES_TABS: readonly { readonly id: ReceivableTitlesTab; readonly label: string }[] = [
  { id: 'ALL', label: 'Todos' },
  { id: 'OVERDUE', label: 'Vencidos' },
  { id: 'DUE_TODAY', label: 'Hoje' },
  { id: 'UPCOMING', label: 'A vencer' },
];

export type ReceivableTitlesSortOption = {
  readonly value: string;
  readonly label: string;
  readonly sort: DashboardReceivableTitlesSort;
  readonly order: DashboardReceivableTitlesOrder;
};

export const RECEIVABLE_TITLES_SORT_OPTIONS: readonly ReceivableTitlesSortOption[] = [
  { value: 'dueDate:asc', label: 'Vencimento (mais antigo)', sort: 'dueDate', order: 'asc' },
  { value: 'dueDate:desc', label: 'Vencimento (mais recente)', sort: 'dueDate', order: 'desc' },
  { value: 'overdueDays:desc', label: 'Maior atraso', sort: 'overdueDays', order: 'desc' },
  { value: 'unpaid:desc', label: 'Maior saldo', sort: 'unpaid', order: 'desc' },
  { value: 'unpaid:asc', label: 'Menor saldo', sort: 'unpaid', order: 'asc' },
  { value: 'customer:asc', label: 'Cliente (A–Z)', sort: 'customer', order: 'asc' },
  { value: 'customer:desc', label: 'Cliente (Z–A)', sort: 'customer', order: 'desc' },
];

/** Mesma ordenação inicial do backend por recorte. */
export function defaultReceivableTitlesSortValue(scope: DashboardReceivableTitlesScope): string {
  return scope === 'overdue_global' ? 'overdueDays:desc' : 'dueDate:asc';
}

export function findReceivableTitlesSortOption(value: string): ReceivableTitlesSortOption {
  return (
    RECEIVABLE_TITLES_SORT_OPTIONS.find((option) => option.value === value) ??
    RECEIVABLE_TITLES_SORT_OPTIONS[0]!
  );
}

export function receivableTitlesTabSituations(
  tab: ReceivableTitlesTab,
): readonly DashboardReceivableTitleSituation[] {
  return tab === 'ALL' ? [] : [tab];
}

export function receivableTitlesTabSummary(
  summary: NonNullable<DashboardReceivableTitlesResponse['summary']>,
  tab: ReceivableTitlesTab,
): { readonly count: number; readonly amount: string } {
  switch (tab) {
    case 'ALL':
      return { count: summary.count, amount: summary.amount };
    case 'OVERDUE':
      return summary.overdue;
    case 'DUE_TODAY':
      return summary.dueToday;
    case 'UPCOMING':
      return summary.upcoming;
  }
}

export function formatReceivableTitleCustomer(item: Pick<DashboardReceivableTitleItem, 'customerName'>): string {
  const trimmed = item.customerName?.trim();
  return trimmed ? trimmed : RECEIVABLE_TITLE_CUSTOMER_FALLBACK;
}

export function formatReceivableTitleDescription(
  item: Pick<DashboardReceivableTitleItem, 'description'>,
): string {
  const trimmed = item.description?.trim();
  return trimmed ? trimmed : RECEIVABLE_TITLE_DESCRIPTION_FALLBACK;
}

export function formatReceivableTitleDelay(
  item: Pick<DashboardReceivableTitleItem, 'situation' | 'overdueDays'>,
): string {
  if (item.situation === 'DUE_TODAY') {
    return 'Vence hoje';
  }
  if (item.situation === 'UPCOMING') {
    return 'A vencer';
  }
  if (item.overdueDays === 1) {
    return '1 dia';
  }
  return item.overdueDays === null ? 'Vencido' : `${item.overdueDays} dias`;
}

/** Pago só quando aplicável: zero vira travessão. */
export function formatReceivableTitlePaid(item: Pick<DashboardReceivableTitleItem, 'paid'>): string {
  return isDecimalZero(item.paid) ? '—' : formatMoneyBrl(item.paid);
}

export function receivableTitlesScopeNote(
  scope: DashboardReceivableTitlesScope,
  monthKey: string | null,
): string {
  if (scope === 'overdue_global') {
    return 'Títulos vencidos de toda a carteira, independentemente do mês selecionado.';
  }
  const month = monthKey ? formatMonthKeyPtBr(monthKey) : 'o mês selecionado';
  return `Títulos com vencimento em ${month}. Vencidos de meses anteriores aparecem em Inadimplência.`;
}

export function receivableTitlesIndicatorLabel(scope: DashboardReceivableTitlesScope): string {
  return scope === 'overdue_global' ? 'Vencido agora' : 'A receber';
}

/** Notas de reconciliação; nunca afirma equivalência D1 que o backend não comprovou. */
export function receivableTitlesReconciliationNotes(
  response: Pick<DashboardReceivableTitlesResponse, 'scope' | 'amountBasis' | 'reconciliation'>,
): readonly string[] {
  const notes: string[] = [];
  const reconciliation = response.reconciliation;
  if (reconciliation && !reconciliation.matches) {
    notes.push(
      'A soma dos títulos difere do indicador. Atualize a página; se persistir, informe o suporte.',
    );
  }
  if (response.amountBasis === 'COST_CENTER_SHARE') {
    notes.push('Saldo = parte do centro de custo. Valor original e pago referem-se ao título inteiro.');
  }
  if (response.scope === 'overdue_global' && reconciliation) {
    if (reconciliation.delinquencyRate === 'NOT_PROVEN') {
      notes.push(
        'Neste centro de custo há título com pagamento parcial ou rateio diferente do saldo: a Taxa D1 usa o valor alocado e pode não corresponder a esta soma.',
      );
    } else if (reconciliation.delinquencyRate === 'NOT_APPLICABLE') {
      notes.push('A Taxa D1 não considera o filtro de categoria.');
    }
  }
  return notes;
}
