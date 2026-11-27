import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ReceivableTitlesPanel } from '../src/components/dashboard/receivable-titles-panel';
import {
  RECEIVABLE_TITLES_UNAVAILABLE_MESSAGE,
  receivableTitlesReconciliationNotes,
} from '../src/components/dashboard/receivable-titles-view';
import { dashboardReceivableTitlesPath } from '../src/lib/api-config';
import { getDashboardReceivableTitles } from '../src/services/dashboard/receivable-titles';
import type {
  DashboardReceivableTitleItem,
  DashboardReceivableTitlesResponse,
} from '../src/services/dashboard/receivable-titles.types';
import { DashboardReceivableTitlesRequestError } from '../src/services/dashboard/receivable-titles.types';

function item(overrides: Partial<DashboardReceivableTitleItem> & { id: string }): DashboardReceivableTitleItem {
  return {
    externalId: `ext-${overrides.id}`,
    customerName: 'Maria Silva',
    description: 'Mensalidade',
    dueDate: '2026-11-05',
    situation: 'OVERDUE',
    overdueDays: 7,
    total: '100',
    paid: '0',
    unpaid: '100',
    partiallyPaid: false,
    categoryNames: [],
    ...overrides,
  };
}

function response(overrides: Partial<DashboardReceivableTitlesResponse> = {}): DashboardReceivableTitlesResponse {
  return {
    today: '2026-11-12',
    scope: 'month',
    monthKey: '2026-11',
    available: true,
    amountBasis: 'INSTALLMENT',
    summary: {
      count: 3,
      amount: '1000.5',
      overdue: { count: 2, amount: '720.5' },
      dueToday: { count: 0, amount: '0' },
      upcoming: { count: 1, amount: '280' },
    },
    filtered: { count: 3, amount: '1000.5' },
    reconciliation: {
      indicator: 'RECEIVABLE_OPEN_STOCK_MONTH',
      indicatorAmount: '1000.5',
      listedAmount: '1000.5',
      matches: true,
      delinquencyRate: null,
    },
    sort: 'dueDate',
    order: 'asc',
    data: [
      item({ id: 'a', total: '1000', paid: '400', unpaid: '600', partiallyPaid: true }),
      item({ id: 'b', customerName: null, description: '  ', unpaid: '120.5', total: '120.5' }),
    ],
    pagination: { limit: 50, nextCursor: 'CURSOR1', hasMore: true },
    ...overrides,
  };
}

type Call = { readonly url: URL };
let calls: Call[] = [];
let handler: (url: URL) => Response | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  calls = [];
  handler = () => json(response());
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, 'http://localhost');
    calls.push({ url });
    return Promise.resolve(handler(url));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderMonth() {
  return render(
    <ReceivableTitlesPanel
      scope="month"
      monthKey="2026-11"
      costCenterId={null}
      categoryId={null}
      lastSuccessfulSyncAt="2026-11-12T18:30:46.239Z"
    />,
  );
}

describe('ReceivableTitlesPanel — scope=month (A receber)', () => {
  it('carrega, mostra títulos, totais, abas, fallbacks e reconciliação', async () => {
    renderMonth();
    expect(screen.getByRole('status').textContent).toContain('Carregando títulos');

    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);

    expect(within(rows[1]!).getByText('Parcial')).toBeTruthy();
    expect(within(rows[1]!).getByText('R$ 1.000,00')).toBeTruthy();
    expect(within(rows[1]!).getByText('R$ 400,00')).toBeTruthy();
    expect(within(rows[1]!).getByText('R$ 600,00')).toBeTruthy();
    expect(within(rows[1]!).getByText('7 dias')).toBeTruthy();
    expect(within(rows[2]!).getByText('Cliente não identificado')).toBeTruthy();
    expect(within(rows[2]!).getByText('Sem descrição')).toBeTruthy();
    expect(within(rows[2]!).getByText('ID ext-b')).toBeTruthy();
    expect(within(rows[2]!).getByText('—')).toBeTruthy();

    expect(screen.getByText(/Vencidos de meses anteriores aparecem em Inadimplência/)).toBeTruthy();
    expect(screen.getByText(/Dados da última sincronização bem-sucedida/)).toBeTruthy();
    expect(screen.getByText('Corresponde ao indicador A receber')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Vencidos \(2\)/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Todos \(3\)/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Exibindo 2 de 3')).toBeTruthy();

    expect(calls[0]!.url.pathname).toBe('/dashboard/receivables/titles');
    expect(calls[0]!.url.searchParams.get('scope')).toBe('month');
    expect(calls[0]!.url.searchParams.get('month')).toBe('2026-11');
    expect(calls[0]!.url.searchParams.get('sort')).toBe('dueDate');
    expect(calls[0]!.url.searchParams.get('order')).toBe('asc');
    expect(calls[0]!.url.searchParams.get('limit')).toBe('50');
  });

  it('aba envia dueSituation e mantém a lista visível enquanto atualiza', async () => {
    renderMonth();
    await screen.findByRole('table');
    handler = () => json(response({ data: [item({ id: 'c', situation: 'UPCOMING', overdueDays: null })], filtered: { count: 1, amount: '280' }, pagination: { limit: 50, nextCursor: null, hasMore: false } }));
    fireEvent.click(screen.getByRole('button', { name: /A vencer \(1\)/ }));
    expect(screen.getByRole('table')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('A vencer', { selector: 'td span' })).toBeTruthy());
    expect(calls.at(-1)!.url.searchParams.get('dueSituation')).toBe('UPCOMING');
    expect(screen.getByText(/Filtro: 1 título/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Carregar mais' })).toBeNull();
  });

  it('busca com debounce envia q; ordenação envia sort/order', async () => {
    renderMonth();
    await screen.findByRole('table');
    fireEvent.change(screen.getByLabelText('Buscar cliente ou descrição'), { target: { value: ' maria ' } });
    await waitFor(() => expect(calls.at(-1)!.url.searchParams.get('q')).toBe('maria'));
    fireEvent.change(screen.getByLabelText('Ordenar por'), { target: { value: 'unpaid:desc' } });
    await waitFor(() => expect(calls.at(-1)!.url.searchParams.get('sort')).toBe('unpaid'));
    expect(calls.at(-1)!.url.searchParams.get('order')).toBe('desc');
    expect(calls.at(-1)!.url.searchParams.get('q')).toBe('maria');
  });

  it('Carregar mais envia o cursor e acrescenta sem duplicar', async () => {
    renderMonth();
    await screen.findByRole('table');
    handler = () =>
      json(response({ data: [item({ id: 'z', customerName: 'Zeca' })], pagination: { limit: 50, nextCursor: null, hasMore: false } }));
    fireEvent.click(screen.getByRole('button', { name: 'Carregar mais' }));
    await screen.findByText('Zeca');
    expect(calls.at(-1)!.url.searchParams.get('cursor')).toBe('CURSOR1');
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: 'Carregar mais' })).toBeNull();
  });

  it('erro ao carregar mais mantém a lista e mostra a mensagem', async () => {
    renderMonth();
    await screen.findByRole('table');
    handler = () => json({ error: { code: 'INTERNAL' } }, 500);
    fireEvent.click(screen.getByRole('button', { name: 'Carregar mais' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Não foi possível carregar os títulos.');
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(3);
  });

  it('erro inicial oferece nova tentativa', async () => {
    handler = () => json({ error: { code: 'INTERNAL' } }, 500);
    renderMonth();
    expect((await screen.findByRole('alert')).textContent).toContain('Não foi possível carregar os títulos.');
    handler = () => json(response());
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    await screen.findByRole('table');
  });

  it('indisponível no centro de custo e vazio', async () => {
    handler = () =>
      json(response({ available: false, summary: null, filtered: null, reconciliation: null, data: [], pagination: { limit: 50, nextCursor: null, hasMore: false } }));
    const { unmount } = renderMonth();
    expect(await screen.findByText(RECEIVABLE_TITLES_UNAVAILABLE_MESSAGE)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    unmount();

    handler = () =>
      json(
        response({
          summary: { count: 0, amount: '0', overdue: { count: 0, amount: '0' }, dueToday: { count: 0, amount: '0' }, upcoming: { count: 0, amount: '0' } },
          filtered: { count: 0, amount: '0' },
          data: [],
          pagination: { limit: 50, nextCursor: null, hasMore: false },
        }),
      );
    renderMonth();
    expect(await screen.findByText('Nenhum título em aberto neste mês.')).toBeTruthy();
  });

  it('sem sincronização concluída informa o estado', async () => {
    render(
      <ReceivableTitlesPanel scope="month" monthKey="2026-11" costCenterId={null} categoryId={null} lastSuccessfulSyncAt={null} />,
    );
    expect(screen.getByText('Nenhuma sincronização concluída ainda.')).toBeTruthy();
    await screen.findByRole('table');
  });
});

describe('ReceivableTitlesPanel — scope=overdue_global (Inadimplência)', () => {
  it('sem abas, maiores atrasos primeiro, sem month, com filtros do card e total vencido', async () => {
    handler = () =>
      json(
        response({
          scope: 'overdue_global',
          monthKey: null,
          sort: 'overdueDays',
          order: 'desc',
          summary: { count: 1, amount: '300', overdue: { count: 1, amount: '300' }, dueToday: { count: 0, amount: '0' }, upcoming: { count: 0, amount: '0' } },
          reconciliation: { indicator: 'RECEIVABLE_OVERDUE_GLOBAL', indicatorAmount: '300', listedAmount: '300', matches: true, delinquencyRate: 'NOT_PROVEN' },
          amountBasis: 'COST_CENTER_SHARE',
          data: [item({ id: 'g', overdueDays: 28, unpaid: '300', total: '300' })],
          pagination: { limit: 50, nextCursor: null, hasMore: false },
        }),
      );
    render(
      <ReceivableTitlesPanel
        scope="overdue_global"
        monthKey="2026-10"
        costCenterId="cc-1"
        categoryId="cat-1"
        lastSuccessfulSyncAt="2026-11-12T18:30:46.239Z"
      />,
    );
    await screen.findByRole('table');
    const params = calls[0]!.url.searchParams;
    expect(params.get('scope')).toBe('overdue_global');
    expect(params.has('month')).toBe(false);
    expect(params.get('sort')).toBe('overdueDays');
    expect(params.get('order')).toBe('desc');
    expect(params.get('costCenter')).toBe('cc-1');
    expect(params.get('category')).toBe('cat-1');
    expect(params.has('dueSituation')).toBe(false);
    expect(screen.queryByRole('group', { name: 'Filtrar por situação' })).toBeNull();
    expect(screen.getByText(/Total vencido/).textContent).toMatch(/R\$\s300,00/);
    expect(screen.getByText('Corresponde ao indicador Vencido agora')).toBeTruthy();
    expect(screen.getByText(/Taxa D1 usa o valor alocado/)).toBeTruthy();
    expect(screen.getByText(/Saldo = parte do centro de custo/)).toBeTruthy();
    expect(screen.getByText('28 dias')).toBeTruthy();
  });

  it('vazio global', async () => {
    handler = () =>
      json(
        response({
          scope: 'overdue_global',
          monthKey: null,
          summary: { count: 0, amount: '0', overdue: { count: 0, amount: '0' }, dueToday: { count: 0, amount: '0' }, upcoming: { count: 0, amount: '0' } },
          data: [],
          pagination: { limit: 50, nextCursor: null, hasMore: false },
        }),
      );
    render(<ReceivableTitlesPanel scope="overdue_global" monthKey={null} costCenterId={null} categoryId={null} lastSuccessfulSyncAt={null} />);
    expect(await screen.findByText('Nenhum título vencido no momento.')).toBeTruthy();
  });
});

describe('reconciliação e serviço', () => {
  it('nunca afirma equivalência D1 não comprovada e sinaliza divergência', () => {
    const base = response();
    expect(receivableTitlesReconciliationNotes(base)).toEqual([]);
    expect(
      receivableTitlesReconciliationNotes({ ...base, reconciliation: { ...base.reconciliation!, matches: false } })[0],
    ).toContain('difere do indicador');
    expect(
      receivableTitlesReconciliationNotes({
        scope: 'overdue_global',
        amountBasis: 'INSTALLMENT',
        reconciliation: { ...base.reconciliation!, indicator: 'RECEIVABLE_OVERDUE_GLOBAL', delinquencyRate: 'NOT_APPLICABLE' },
      }),
    ).toEqual(['A Taxa D1 não considera o filtro de categoria.']);
  });

  it('monta a URL só com parâmetros presentes', () => {
    expect(dashboardReceivableTitlesPath({ scope: 'overdue_global', monthKey: '2026-11' })).toBe(
      '/dashboard/receivables/titles?scope=overdue_global',
    );
    expect(
      dashboardReceivableTitlesPath({
        scope: 'month',
        monthKey: '2026-11',
        dueSituations: ['OVERDUE', 'DUE_TODAY'],
        query: ' ana ',
        sort: 'customer',
        order: 'asc',
        limit: 20,
        cursor: 'abc',
      }),
    ).toBe(
      '/dashboard/receivables/titles?scope=month&month=2026-11&dueSituation=OVERDUE%2CDUE_TODAY&q=ana&sort=customer&order=asc&limit=20&cursor=abc',
    );
  });

  it('classifica 401, 403 e resposta inválida', async () => {
    handler = () => json({ error: { code: 'UNAUTHENTICATED' } }, 401);
    await expect(getDashboardReceivableTitles({ scope: 'month' })).rejects.toMatchObject({ kind: 'unauthenticated' });
    handler = () => json({ error: { code: 'FORBIDDEN' } }, 403);
    await expect(getDashboardReceivableTitles({ scope: 'month' })).rejects.toMatchObject({ kind: 'forbidden' });
    handler = () => json({ data: 'x' });
    await expect(getDashboardReceivableTitles({ scope: 'month' })).rejects.toBeInstanceOf(
      DashboardReceivableTitlesRequestError,
    );
  });
});
