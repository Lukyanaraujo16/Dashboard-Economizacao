'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';

import { formatMoneyBrl } from '../../lib/format-money-brl';
import { getDashboardReceivableTitles } from '../../services/dashboard/receivable-titles';
import type {
  DashboardReceivableTitleItem,
  DashboardReceivableTitlesResponse,
  DashboardReceivableTitlesScope,
} from '../../services/dashboard/receivable-titles.types';
import { DashboardReceivableTitlesRequestError } from '../../services/dashboard/receivable-titles.types';
import { formatSyncTimestamp } from './dashboard-overview-view';
import { formatCivilDatePtBr } from './dashboard-upcoming-view';
import {
  RECEIVABLE_TITLES_PAGE_SIZE,
  RECEIVABLE_TITLES_SORT_OPTIONS,
  RECEIVABLE_TITLES_TABS,
  RECEIVABLE_TITLES_UNAVAILABLE_MESSAGE,
  defaultReceivableTitlesSortValue,
  findReceivableTitlesSortOption,
  formatReceivableTitleCustomer,
  formatReceivableTitleDelay,
  formatReceivableTitleDescription,
  formatReceivableTitlePaid,
  receivableTitlesIndicatorLabel,
  receivableTitlesReconciliationNotes,
  receivableTitlesScopeNote,
  receivableTitlesTabSituations,
  receivableTitlesTabSummary,
  type ReceivableTitlesTab,
} from './receivable-titles-view';
import styles from './receivable-titles-panel.module.css';

const SEARCH_DEBOUNCE_MS = 300;
const FAILURE_MESSAGE = 'Não foi possível carregar os títulos.';

export type ReceivableTitlesPanelProps = {
  readonly scope: DashboardReceivableTitlesScope;
  /** Mês do card (YYYY-MM); null = mês corrente. Ignorado em overdue_global. */
  readonly monthKey: string | null;
  readonly costCenterId: string | null;
  readonly categoryId: string | null;
  /** `integration.lastSuccessfulSyncAt` do overview. */
  readonly lastSuccessfulSyncAt: string | null;
};

type Meta = Omit<DashboardReceivableTitlesResponse, 'data' | 'pagination'>;

type ListState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | {
      readonly kind: 'ready';
      readonly meta: Meta;
      readonly items: readonly DashboardReceivableTitleItem[];
      readonly nextCursor: string | null;
      readonly loadingMore: boolean;
      readonly loadMoreError: string | null;
      /** Nova consulta (aba, busca, ordenação) em andamento; mantém a lista anterior visível. */
      readonly refreshing: boolean;
    };

function errorMessage(error: unknown): string {
  return error instanceof DashboardReceivableTitlesRequestError ? error.message : FAILURE_MESSAGE;
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof DOMException && error.name === 'AbortError');
}

/**
 * Detalhamento reutilizável dos títulos de "A receber" (scope=month) e de
 * "Vencido agora"/Inadimplência (scope=overdue_global). Valores e totais vêm do
 * backend (seletores oficiais); o componente não soma nem recalcula nada.
 */
export function ReceivableTitlesPanel({
  scope,
  monthKey,
  costCenterId,
  categoryId,
  lastSuccessfulSyncAt,
}: ReceivableTitlesPanelProps) {
  const searchId = useId();
  const sortId = useId();
  const [tab, setTab] = useState<ReceivableTitlesTab>('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [sortValue, setSortValue] = useState(() => defaultReceivableTitlesSortValue(scope));
  const [reloadToken, setReloadToken] = useState(0);
  const [state, setState] = useState<ListState>({ kind: 'loading' });
  const loadMoreAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const handle = setTimeout(() => setQuery(searchInput.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(handle);
  }, [searchInput]);

  const sortOption = findReceivableTitlesSortOption(sortValue);
  const requestOptions = useCallback(
    (cursor: string | null) => ({
      scope,
      monthKey: scope === 'month' ? monthKey : null,
      costCenterId,
      categoryId,
      dueSituations: scope === 'month' ? receivableTitlesTabSituations(tab) : [],
      query,
      sort: sortOption.sort,
      order: sortOption.order,
      limit: RECEIVABLE_TITLES_PAGE_SIZE,
      cursor,
    }),
    [scope, monthKey, costCenterId, categoryId, tab, query, sortOption.sort, sortOption.order],
  );

  useEffect(() => {
    const controller = new AbortController();
    loadMoreAbortRef.current?.abort();
    setState((current) =>
      current.kind === 'ready'
        ? { ...current, refreshing: true, loadingMore: false, loadMoreError: null }
        : { kind: 'loading' },
    );
    getDashboardReceivableTitles(requestOptions(null), controller.signal)
      .then((response) => {
        if (controller.signal.aborted) {
          return;
        }
        const { data, pagination, ...meta } = response;
        setState({
          kind: 'ready',
          meta,
          items: data,
          nextCursor: pagination.hasMore ? pagination.nextCursor : null,
          loadingMore: false,
          loadMoreError: null,
          refreshing: false,
        });
      })
      .catch((error: unknown) => {
        if (isAbort(error, controller.signal)) {
          return;
        }
        setState({ kind: 'error', message: errorMessage(error) });
      });
    return () => controller.abort();
  }, [requestOptions, reloadToken]);

  useEffect(() => () => loadMoreAbortRef.current?.abort(), []);

  const loadMore = useCallback(() => {
    if (state.kind !== 'ready' || state.nextCursor === null || state.loadingMore || state.refreshing) {
      return;
    }
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    const cursor = state.nextCursor;
    setState({ ...state, loadingMore: true, loadMoreError: null });
    getDashboardReceivableTitles(requestOptions(cursor), controller.signal)
      .then((response) => {
        if (controller.signal.aborted) {
          return;
        }
        setState((current) =>
          current.kind !== 'ready'
            ? current
            : {
                ...current,
                items: [...current.items, ...response.data],
                nextCursor: response.pagination.hasMore ? response.pagination.nextCursor : null,
                loadingMore: false,
              },
        );
      })
      .catch((error: unknown) => {
        if (isAbort(error, controller.signal)) {
          return;
        }
        setState((current) =>
          current.kind !== 'ready'
            ? current
            : { ...current, loadingMore: false, loadMoreError: errorMessage(error) },
        );
      });
  }, [state, requestOptions]);

  const freshness = formatSyncTimestamp(lastSuccessfulSyncAt);
  const indicatorLabel = receivableTitlesIndicatorLabel(scope);
  const filtersActive = query !== '' || (scope === 'month' && tab !== 'ALL');

  return (
    <section className={styles.root} aria-label={`Títulos de ${indicatorLabel}`}>
      <p className={styles.note}>{receivableTitlesScopeNote(scope, monthKey)}</p>
      <p className={styles.freshness}>
        {freshness ? (
          <>
            Dados da última sincronização bem-sucedida:{' '}
            <time dateTime={lastSuccessfulSyncAt ?? undefined}>{freshness}</time>
          </>
        ) : (
          'Nenhuma sincronização concluída ainda.'
        )}
      </p>

      {state.kind === 'ready' && state.meta.available && state.meta.summary && scope === 'month' ? (
        <div className={styles.tabs} role="group" aria-label="Filtrar por situação">
          {RECEIVABLE_TITLES_TABS.map((option) => {
            const bucket = receivableTitlesTabSummary(state.meta.summary!, option.id);
            const selected = tab === option.id;
            return (
              <button
                key={option.id}
                type="button"
                className={selected ? styles.tabSelected : styles.tab}
                aria-pressed={selected}
                onClick={() => setTab(option.id)}
              >
                <span className={styles.tabLabel}>
                  {option.label} ({bucket.count})
                </span>
                <span className={styles.tabAmount}>{formatMoneyBrl(bucket.amount)}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className={styles.controls}>
        <label className={styles.control} htmlFor={searchId}>
          <span className={styles.controlLabel}>Buscar cliente ou descrição</span>
          <input
            id={searchId}
            className={styles.input}
            type="search"
            maxLength={100}
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
          />
        </label>
        <label className={styles.control} htmlFor={sortId}>
          <span className={styles.controlLabel}>Ordenar por</span>
          <select
            id={sortId}
            className={styles.input}
            value={sortValue}
            onChange={(event) => setSortValue(event.target.value)}
          >
            {RECEIVABLE_TITLES_SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Região viva sempre montada: leitores de tela anunciam a troca do texto. */}
      <p className={styles.status} role="status" aria-live="polite">
        {state.kind === 'loading'
          ? 'Carregando títulos…'
          : state.kind === 'ready' && state.refreshing
            ? 'Atualizando…'
            : ''}
      </p>

      {state.kind === 'error' ? (
        <div className={styles.errorBox} role="alert">
          <p className={styles.errorText}>{state.message}</p>
          <button type="button" className={styles.button} onClick={() => setReloadToken((value) => value + 1)}>
            Tentar novamente
          </button>
        </div>
      ) : null}

      {state.kind === 'ready' && !state.meta.available ? (
        <p className={styles.status}>{RECEIVABLE_TITLES_UNAVAILABLE_MESSAGE}</p>
      ) : null}

      {state.kind === 'ready' && state.meta.available && state.meta.summary ? (
        <>
          <p className={styles.total}>
            <span>
              Total {scope === 'overdue_global' ? 'vencido' : 'do mês'} ({state.meta.summary.count}{' '}
              {state.meta.summary.count === 1 ? 'título' : 'títulos'}):{' '}
              <strong>{formatMoneyBrl(state.meta.summary.amount)}</strong>
            </span>
            {state.meta.reconciliation?.matches ? (
              <span className={styles.reconciled}>Corresponde ao indicador {indicatorLabel}</span>
            ) : null}
          </p>
          {receivableTitlesReconciliationNotes(state.meta).map((note) => (
            <p key={note} className={styles.caveat}>
              {note}
            </p>
          ))}

          {state.items.length === 0 ? (
            <p className={styles.status}>
              {filtersActive
                ? 'Nenhum título encontrado para os filtros.'
                : scope === 'overdue_global'
                  ? 'Nenhum título vencido no momento.'
                  : 'Nenhum título em aberto neste mês.'}
            </p>
          ) : (
            <>
              {state.meta.filtered && filtersActive ? (
                <p className={styles.caption}>
                  Filtro: {state.meta.filtered.count}{' '}
                  {state.meta.filtered.count === 1 ? 'título' : 'títulos'} ·{' '}
                  {formatMoneyBrl(state.meta.filtered.amount)}
                </p>
              ) : null}
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <caption className={styles.visuallyHidden}>Títulos de {indicatorLabel}</caption>
                  <thead>
                    <tr>
                      <th scope="col">Cliente</th>
                      <th scope="col">Descrição</th>
                      <th scope="col">Vencimento</th>
                      <th scope="col">Atraso</th>
                      <th scope="col" className={styles.numeric}>
                        Original
                      </th>
                      <th scope="col" className={styles.numeric}>
                        Pago
                      </th>
                      <th scope="col" className={styles.numeric}>
                        Saldo
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.items.map((item) => (
                      <tr key={item.id}>
                        <td data-label="Cliente">
                          <span className={styles.cellValue}>
                            <span className={item.customerName?.trim() ? styles.customer : styles.missing}>
                              {formatReceivableTitleCustomer(item)}
                            </span>
                            {item.partiallyPaid ? <span className={styles.badge}>Parcial</span> : null}
                          </span>
                        </td>
                        <td data-label="Descrição">
                          <span className={styles.cellValue}>
                            <span className={item.description?.trim() ? undefined : styles.missing}>
                              {formatReceivableTitleDescription(item)}
                            </span>
                            <span className={styles.identifier} title={`ID ${item.externalId}`}>
                              ID {item.externalId}
                            </span>
                          </span>
                        </td>
                        <td data-label="Vencimento">{formatCivilDatePtBr(item.dueDate)}</td>
                        <td data-label="Atraso" className={styles.delay}>
                          <span className={item.situation === 'OVERDUE' ? styles.overdue : undefined}>
                            {formatReceivableTitleDelay(item)}
                          </span>
                        </td>
                        <td data-label="Original" className={styles.numeric}>
                          {formatMoneyBrl(item.total)}
                        </td>
                        <td data-label="Pago" className={styles.numeric}>
                          {formatReceivableTitlePaid(item)}
                        </td>
                        <td data-label="Saldo" className={styles.numeric}>
                          <span className={styles.balance}>{formatMoneyBrl(item.unpaid)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className={styles.caption}>
                Exibindo {state.items.length} de{' '}
                {state.meta.filtered?.count ?? state.meta.summary.count}
              </p>
              {state.loadMoreError ? (
                <p className={styles.errorText} role="alert">
                  {state.loadMoreError}
                </p>
              ) : null}
              {state.nextCursor !== null ? (
                <button
                  type="button"
                  className={styles.button}
                  onClick={loadMore}
                  disabled={state.loadingMore || state.refreshing}
                >
                  {state.loadingMore ? 'Carregando…' : 'Carregar mais'}
                </button>
              ) : null}
            </>
          )}
        </>
      ) : null}
    </section>
  );
}
