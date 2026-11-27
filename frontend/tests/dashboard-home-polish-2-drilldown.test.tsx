import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DashboardPage } from '../src/components/dashboard';
import { getDashboardOverview } from '../src/services/dashboard/overview';
import type { DashboardOverviewResponse } from '../src/services/dashboard/overview.types';
import { getDashboardMonthEndCashPressure } from '../src/services/dashboard/month-end-cash-pressure';
import type { DashboardMonthEndCashPressureResponse } from '../src/services/dashboard/month-end-cash-pressure.types';
import { getDashboardMonthlyCashFlow } from '../src/services/dashboard/monthly-cash-flow';
import type { DashboardMonthlyCashFlowResponse } from '../src/services/dashboard/monthly-cash-flow.types';
import { getDashboardCashMovementHistory } from '../src/services/dashboard/cash-movement-history';
import { getDashboardCashExpectedHorizon } from '../src/services/dashboard/cash-expected-horizon';
import { getDashboardRevenueGoal } from '../src/services/dashboard/revenue-goal';
import type { RevenueGoalSnapshot } from '../src/services/dashboard/revenue-goal.types';
import { getDashboardCostCenters } from '../src/services/dashboard/cost-centers';
import { getDashboardCategories } from '../src/services/dashboard/categories';
import { getDashboardExpectedReceivableDetails } from '../src/services/dashboard/expected-receivable-details';
import { getDashboardExpectedPayableDetails } from '../src/services/dashboard/expected-payable-details';
import { getDashboardReceivableStockDetails } from '../src/services/dashboard/receivable-stock-details';
import { getDashboardPayableStockDetails } from '../src/services/dashboard/payable-stock-details';
import { ThemeProvider } from '../src/theme';
import {
  cashFlowHomeFixture,
  emptyCashCategoryComposition,
} from './helpers/monthly-cash-flow-fixture';
import {
  createAuthenticatedGetCurrentUser,
  mockAuthenticatedUser,
  renderWithAuth,
} from './helpers/render-with-auth';

let dashboardSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => dashboardSearchParams,
}));

vi.mock('../src/services/dashboard/overview', () => ({ getDashboardOverview: vi.fn() }));
vi.mock('../src/services/dashboard/month-end-cash-pressure', () => ({
  getDashboardMonthEndCashPressure: vi.fn(),
}));
vi.mock('../src/services/dashboard/monthly-cash-flow', () => ({
  getDashboardMonthlyCashFlow: vi.fn(),
}));
vi.mock('../src/services/dashboard/cash-movement-history', () => ({
  getDashboardCashMovementHistory: vi.fn(),
}));
vi.mock('../src/services/dashboard/cash-expected-horizon', () => ({
  getDashboardCashExpectedHorizon: vi.fn(),
}));
vi.mock('../src/services/dashboard/revenue-goal', () => ({
  getDashboardRevenueGoal: vi.fn(),
  putDashboardRevenueGoal: vi.fn(),
}));
vi.mock('../src/services/dashboard/expense-ceiling', () => ({
  getDashboardExpenseCeiling: vi.fn(),
  putDashboardExpenseCeiling: vi.fn(),
}));
vi.mock('../src/services/dashboard/cost-centers', () => ({ getDashboardCostCenters: vi.fn() }));
vi.mock('../src/services/dashboard/categories', () => ({ getDashboardCategories: vi.fn() }));
vi.mock('../src/services/dashboard/expected-receivable-details', () => ({
  getDashboardExpectedReceivableDetails: vi.fn(),
}));
vi.mock('../src/services/dashboard/expected-payable-details', () => ({
  getDashboardExpectedPayableDetails: vi.fn(),
}));
vi.mock('../src/services/dashboard/receivable-stock-details', () => ({
  getDashboardReceivableStockDetails: vi.fn(),
}));
vi.mock('../src/services/dashboard/payable-stock-details', () => ({
  getDashboardPayableStockDetails: vi.fn(),
}));

const getOverview = vi.mocked(getDashboardOverview);
const getMonthEnd = vi.mocked(getDashboardMonthEndCashPressure);
const getMonthlyCashFlow = vi.mocked(getDashboardMonthlyCashFlow);
const getHistory = vi.mocked(getDashboardCashMovementHistory);
const getHorizon = vi.mocked(getDashboardCashExpectedHorizon);
const getRevenueGoal = vi.mocked(getDashboardRevenueGoal);
const getCostCenters = vi.mocked(getDashboardCostCenters);
const getCategories = vi.mocked(getDashboardCategories);
const getExpectedReceivableDetails = vi.mocked(getDashboardExpectedReceivableDetails);
const getExpectedPayableDetails = vi.mocked(getDashboardExpectedPayableDetails);
const getReceivableStockDetails = vi.mocked(getDashboardReceivableStockDetails);
const getPayableStockDetails = vi.mocked(getDashboardPayableStockDetails);

const syncedOverview: DashboardOverviewResponse = {
  today: '2026-08-19',
  receivables: { open: '8.5', overdue: '0', upcoming: '8.5' },
  payables: { open: '20', overdue: '0', upcoming: '20' },
  delinquency: { overdueUnpaid: '0', openUnpaid: '8.5', rate: '0' },
  integration: {
    status: 'CONNECTED',
    lastSuccessfulSyncAt: '2026-08-10T09:00:00.000Z',
    lastErrorCode: null,
  },
};

const cashZeroOverdue: DashboardMonthlyCashFlowResponse = {
  ...cashFlowHomeFixture,
  overdue: {
    receivables: '0',
    payables: '0',
    ofMonth: { receivables: '0', payables: '0' },
  },
};

const previousMonthCashFlow: DashboardMonthlyCashFlowResponse = {
  ...cashFlowHomeFixture,
  monthKey: '2026-07',
  billing: '500000.00',
  realized: { inflows: '400000.00', outflows: '100000.00', result: '300000.00' },
  expected: { receivables: '0', payables: '0', result: '0' },
  overdue: {
    receivables: '0',
    payables: '0',
    ofMonth: { receivables: '0', payables: '0' },
  },
  realizedByCategory: {
    inflows: emptyCashCategoryComposition('0'),
    outflows: emptyCashCategoryComposition('0'),
  },
  daily: {
    realized: [
      { date: '2026-07-10', inflows: '400000.00', outflows: '100000.00', result: '300000.00' },
    ],
    expected: [],
  },
};

const monthEnd: DashboardMonthEndCashPressureResponse = {
  today: '2026-08-19',
  monthKey: '2026-08',
  from: '2026-08-19',
  to: '2026-08-31',
  summary: { receivable: '111111.11', payable: '22222.22', net: '88888.89' },
};

const goal: RevenueGoalSnapshot = {
  monthKey: '2026-08',
  target: '1000000',
  actual: '999999.99',
  achievementRate: '99.999999',
  remaining: '0.01',
  exceeded: null,
  status: 'IN_PROGRESS',
  history: [],
};

function section(id: string): HTMLElement {
  const node = document.querySelector(`[data-financial-section="${id}"]`);
  expect(node).toBeTruthy();
  return node as HTMLElement;
}

function kpiScope(title: string) {
  const heading = within(section('resumo-financeiro')).getByRole('heading', { name: title });
  const card = heading.closest('[data-tone]');
  expect(card).toBeTruthy();
  return within(card as HTMLElement);
}

function renderDashboard() {
  return renderWithAuth(
    <ThemeProvider>
      <DashboardPage />
    </ThemeProvider>,
    {
      getCurrentUserAction: createAuthenticatedGetCurrentUser(mockAuthenticatedUser),
      hydrateOnMount: true,
    },
  );
}

async function openSectionExpand(sectionId: string) {
  renderDashboard();
  const scope = await waitFor(() => {
    const node = within(section(sectionId));
    expect(node.getByRole('button', { name: 'Expandir' })).toBeTruthy();
    return node;
  });
  fireEvent.click(scope.getByRole('button', { name: 'Expandir' }));
  return screen.findByRole('dialog');
}

async function openKpiExpand(title: string) {
  renderDashboard();
  const scope = await waitFor(() => {
    const card = kpiScope(title);
    expect(card.getByRole('button', { name: 'Expandir' })).toBeTruthy();
    return card;
  });
  fireEvent.click(scope.getByRole('button', { name: 'Expandir' }));
  return screen.findByRole('dialog');
}

beforeEach(() => {
  dashboardSearchParams = new URLSearchParams();
  getOverview.mockResolvedValue(syncedOverview);
  getMonthEnd.mockResolvedValue(monthEnd);
  getMonthlyCashFlow.mockImplementation(async (month) =>
    month === '2026-07' ? previousMonthCashFlow : cashZeroOverdue,
  );
  getHistory.mockResolvedValue({
    today: '2026-08-19',
    startMonth: '2025-09',
    endMonth: '2026-08',
    costCenterCashSplit: true,
    months: Array.from({ length: 12 }, (_, i) => {
      const date = new Date(Date.UTC(2025, 8 + i, 1));
      return {
        monthKey: `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`,
        realized: { inflows: '10', outflows: '5', result: '5' },
      };
    }),
  });
  getHorizon.mockResolvedValue({
    today: '2026-08-19',
    startMonth: '2026-08',
    endMonth: '2026-10',
    horizon: 3,
    costCenterCashSplit: true,
    totals: { receivables: '100', payables: '40', result: '60' },
    months: [
      {
        monthKey: '2026-08',
        expected: { receivables: '100', payables: '40', result: '60' },
      },
    ],
  });
  getRevenueGoal.mockResolvedValue(goal);
  getCostCenters.mockResolvedValue({ items: [] });
  getCategories.mockResolvedValue({ items: [] });
  getExpectedReceivableDetails.mockResolvedValue({
    today: '2026-08-19',
    monthKey: '2026-08',
    from: '2026-08-01',
    to: '2026-08-31',
    available: true,
    total: '0',
    items: [],
  });
  getExpectedPayableDetails.mockResolvedValue({
    today: '2026-08-19',
    monthKey: '2026-08',
    from: '2026-08-01',
    to: '2026-08-31',
    available: true,
    total: '0',
    items: [],
  });
  getReceivableStockDetails.mockResolvedValue({
    today: '2026-08-19',
    available: true,
    total: '111111.11',
    overdue: '0',
    dueToday: '0',
    upcoming: '111111.11',
    items: [],
  });
  getPayableStockDetails.mockResolvedValue({
    today: '2026-08-19',
    available: true,
    total: '22222.22',
    overdue: '0',
    dueToday: '0',
    upcoming: '22222.22',
    items: [],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe('PRE-F13-HOME-POLISH-2 — drill-down e cobertura', () => {
  it('P2-5/P2-6/P2-7 — Inadimplência zero com empty state honesto', async () => {
    const dialog = await openSectionExpand('inadimplencia');
    expect(within(dialog).getByRole('heading', { name: 'Inadimplência' })).toBeTruthy();
    expect(within(dialog).getByText('Vencido agora')).toBeTruthy();
    expect(within(dialog).getByText(/R\$\s*0,00/)).toBeTruthy();
    expect(
      within(dialog).getByText('Nenhum valor a receber vencido no momento.'),
    ).toBeTruthy();
    // Marco D1: a lista de títulos vencidos substitui o aviso de indisponibilidade.
    expect(within(dialog).getByRole('region', { name: 'Títulos de Vencido agora' })).toBeTruthy();
    expect(
      within(dialog).queryByText(/Lista de títulos vencidos ainda não disponível/),
    ).toBeNull();
    expect(within(dialog).queryByText(/parcela/i)).toBeNull();
    expect(within(dialog).queryByText(/competência/i)).toBeNull();
  });

  it('P2-9 — A receber abre via KPI', async () => {
    const dialog = await openKpiExpand('A receber');
    expect(within(dialog).getByRole('heading', { name: 'A receber' })).toBeTruthy();
    // Marco D1: lista completa do mês abaixo do gráfico.
    expect(within(dialog).getByRole('region', { name: 'Títulos de A receber' })).toBeTruthy();
  });

  it('P2-10 — Despesas abre via KPI', async () => {
    const dialog = await openKpiExpand('Despesas');
    expect(within(dialog).getByRole('heading', { name: 'Despesas' })).toBeTruthy();
    expect(within(dialog).getByText('Pago')).toBeTruthy();
  });

  it('P2-11 — Contas a pagar abre via KPI', async () => {
    const dialog = await openKpiExpand('Contas a pagar');
    expect(within(dialog).getByRole('heading', { name: 'Contas a pagar' })).toBeTruthy();
    expect(within(dialog).getByText('Total em aberto')).toBeTruthy();
  });

  it('P2-12 — Resultado abre via KPI', async () => {
    const dialog = await openKpiExpand('Resultado');
    expect(within(dialog).getByRole('heading', { name: 'Resultado' })).toBeTruthy();
  });

  it('P2-13 — Faturamento abre via KPI', async () => {
    const dialog = await openKpiExpand('Faturamento');
    expect(within(dialog).getByRole('heading', { name: 'Faturamento' })).toBeTruthy();
  });

  it('P2-17 — Comparativo mensal removido da Home (08-B.4)', async () => {
    renderDashboard();
    await waitFor(() => {
      expect(document.querySelector('[data-cash-flow-state="ready"]')).toBeTruthy();
    });
    expect(document.querySelector('[data-financial-section="comparativo-mensal"]')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Comparativo mensal' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Movimentação financeira' })).toBeTruthy();
  });

  it('P2-18 — Movimentação permanece funcionando com toggle Mensal', async () => {
    const dialog = await openSectionExpand('movimentacao-financeira');
    expect(within(dialog).getByRole('heading', { name: 'Movimentação financeira' })).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Previsto' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mensal' }));
    expect(within(dialog).getByRole('button', { name: 'Realizado' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Previsto' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Previsto' }));
    await waitFor(() => {
      expect(within(dialog).getByText(/Horizonte da previsão/i)).toBeTruthy();
    });
  });

  it('P2-19 — Meta permanece funcionando', async () => {
    const dialog = await openSectionExpand('meta-faturamento');
    expect(within(dialog).getByRole('heading', { name: 'Meta de faturamento' })).toBeTruthy();
  });

  it('P2-20/P2-21/P2-22 — barras A receber semânticas; sem modal Já recebido', async () => {
    renderDashboard();
    await waitFor(() => {
      expect(kpiScope('Faturamento').getByText(/R\$\s*999\.999,99/)).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: 'Abrir detalhe de Já recebido' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Leitura executiva' })).toBeNull();

    fireEvent.click(kpiScope('A receber').getByRole('button', { name: 'Expandir' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Estoque financeiro em aberto')).toBeTruthy();
    expect(within(dialog).getByText('Total em aberto')).toBeTruthy();
    expect(within(dialog).queryByText(/competência/i)).toBeNull();
  });

  it('P2-23/P2-24/P2-25 — competência fora; KPIs estáveis; transferências neutras', async () => {
    renderDashboard();
    await waitFor(() => {
      expect(kpiScope('Faturamento').getByText(/R\$\s*999\.999,99/)).toBeTruthy();
    });
    expect(kpiScope('Contas a pagar').getByText(/R\$\s*22\.222,22/)).toBeTruthy();
    expect(kpiScope('Despesas').getByText(/R\$\s*133\.333,33/)).toBeTruthy();
    fireEvent.click(kpiScope('Faturamento').getByRole('button', { name: 'Expandir' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText(/competência/i)).toBeNull();
    expect(within(dialog).queryByText(/transferência/i)).toBeNull();
  });

  it('P2-26/P2-27/P2-28 — Escape/close, keyboard e dialog mobile', async () => {
    const dialog = await openSectionExpand('inadimplencia');
    expect(dialog.className).toMatch(/dialog/i);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const expandBtn = within(section('inadimplencia')).getByRole('button', { name: 'Expandir' });
    const shell = expandBtn.closest('[data-financial-section="inadimplencia"]');
    expect(shell).toBeTruthy();
    (shell as HTMLElement).focus();
    fireEvent.keyDown(shell as HTMLElement, { key: 'Enter' });
    const reopened = await screen.findByRole('dialog');
    fireEvent.click(within(reopened).getByRole('button', { name: 'Fechar' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});
