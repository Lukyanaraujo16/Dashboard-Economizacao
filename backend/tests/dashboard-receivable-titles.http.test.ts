import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../src/app/build-app.js';
import { loadEnvironment } from '../src/config/env.js';
import { Prisma } from '../src/generated/prisma/client.js';
import type { FinancialInstallmentStatus } from '../src/generated/prisma/client.js';
import { encryptSecret } from '../src/infrastructure/crypto/secret-box.js';
import { disconnectPrisma, getPrismaClient } from '../src/infrastructure/database/prisma.js';
import {
  createArgon2idPasswordHasher,
  createUserCredentialRepository,
  createUserRepository,
} from '../src/modules/auth/index.js';
import { buildSessionKeyPrefix } from '../src/modules/auth/session/redis-session-store.js';
import { createContaAzulFinancialRepository } from '../src/modules/integrations/conta-azul/repositories/financial.repository.js';
import { createContaAzulIntegrationRepository } from '../src/modules/integrations/conta-azul/repositories/integration.repository.js';
import { createTenantRepository } from '../src/modules/tenant/repositories/tenant.repository.js';
import { cleanTestDatabase } from './helpers/test-database.js';

const TEST_AUTH_SECRET = 'test-auth-secret-foundation-1-1a-32chars';
const TEST_REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const VALID_PASSWORD = 'Password#12345';

const apps = new Set<Awaited<ReturnType<typeof buildApp>>>();
const prisma = getPrismaClient();
const tenants = createTenantRepository(prisma);
const integrations = createContaAzulIntegrationRepository(prisma);
const financial = createContaAzulFinancialRepository(prisma);
const users = createUserRepository(prisma);
const credentials = createUserCredentialRepository(prisma);
const passwordHasher = createArgon2idPasswordHasher();

beforeAll(() => {
  process.env.AUTH_SECRET = TEST_AUTH_SECRET;
  process.env.REDIS_URL = TEST_REDIS_URL;
  process.env.NODE_ENV = 'test';
});

afterEach(async () => {
  await Promise.all(
    [...apps].map(async (app) => {
      try {
        const prefix = buildSessionKeyPrefix('test');
        const keys = await app.redis.keys(`${prefix}*`);
        if (keys.length > 0) {
          await app.redis.del(...keys);
        }
      } catch {
        // ignore
      }
      try {
        await app.close();
      } catch {
        // ignore
      }
    }),
  );
  apps.clear();
  await cleanTestDatabase(prisma);
});

afterAll(async () => {
  await disconnectPrisma();
});

function readSessionCookie(setCookieHeader: string | string[] | undefined): string | undefined {
  const values = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const withValue = values.filter((value) => /^dashboard\.sid=[^;]+/.test(value));
  return withValue.at(-1);
}

function cookieValue(setCookie: string): string {
  return setCookie.split(';')[0] ?? setCookie;
}

async function buildTestApp() {
  const app = await buildApp();
  apps.add(app);
  return app;
}

async function createUser(options: {
  email: string;
  role: 'ADMIN' | 'SUPER_ADMIN' | 'USER';
  tenantId?: string | null;
}) {
  const user = await users.create({
    name: options.email,
    email: options.email,
    role: options.role,
    tenantId: options.role === 'USER' ? (options.tenantId ?? null) : null,
    status: 'ACTIVE',
  });
  await credentials.create({
    userId: user.id,
    passwordHash: await passwordHasher.hash(VALID_PASSWORD),
  });
  return user;
}

async function loginAs(app: Awaited<ReturnType<typeof buildApp>>, email: string) {
  const response = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { email, password: VALID_PASSWORD },
  });
  expect(response.statusCode).toBe(200);
  const cookie = readSessionCookie(response.headers['set-cookie']);
  expect(cookie).toBeTruthy();
  return cookieValue(cookie!);
}

async function seedConnected(name: string) {
  const environment = loadEnvironment();
  const tenant = await tenants.create({ name, displayName: name });
  const integration = await integrations.persistConnectedTokens({
    tenantId: tenant.id,
    encryptedAccessToken: encryptSecret(
      'access-token-secret',
      environment.integrationEncryptionKey!,
    ),
    encryptedRefreshToken: encryptSecret(
      'refresh-token-secret',
      environment.integrationEncryptionKey!,
    ),
    accessExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    tokenType: 'Bearer',
    at: new Date(),
  });
  return { tenant, integration };
}

function installment(input: {
  readonly externalId: string;
  readonly dueDate: string;
  readonly unpaid?: string;
  readonly paid?: string;
  readonly total?: string;
  readonly status?: FinancialInstallmentStatus;
  readonly categoryExternalIds?: readonly string[];
  readonly externalPartyId?: string | null;
  readonly description?: string | null;
}) {
  const unpaid = new Prisma.Decimal(input.unpaid ?? '0');
  const paid = new Prisma.Decimal(input.paid ?? '0');
  const total = new Prisma.Decimal(input.total ?? unpaid.plus(paid).toString());
  const dueDate = new Date(`${input.dueDate}T00:00:00.000Z`);
  return {
    externalId: input.externalId,
    description: input.description === undefined ? input.externalId : input.description,
    dueDate,
    competenceDate: dueDate,
    upstreamCreatedAt: null,
    upstreamUpdatedAt: null,
    status: input.status ?? 'OPEN',
    upstreamStatus: input.status ?? 'OPEN',
    total,
    paid,
    unpaid,
    externalPartyId: input.externalPartyId ?? null,
    externalPartyName: null,
    categoryExternalIds: [...(input.categoryExternalIds ?? [])],
  };
}

/** 12/11/2026 23:30 em São Paulo = 13/11/2026 02:30 UTC: "hoje" civil continua 12/11. */
const FIXED_NOW = new Date('2026-11-13T02:30:00.000Z');
const MONTH = '2026-11';

type Seeded = Awaited<ReturnType<typeof seedConnected>>;

function scopeOf(seeded: Seeded) {
  return { tenantId: seeded.tenant.id, integrationId: seeded.integration.id, syncedAt: new Date() };
}

/**
 * Carteira do tenant principal (hoje = 2026-11-12):
 * - prev-overdue  2026-10-15  300     vencido de mês anterior (só no global)
 * - cur-overdue   2026-11-05  120.50  vencido do mês
 * - partial       2026-11-03  600     parcial (total 1000, pago 400)
 * - due-today     2026-11-12  80      vence hoje (não vencido)
 * - future        2026-11-25  200     a vencer, sem cliente e sem descrição
 * - next-month    2026-12-10  50      fora do mês
 * - renegotiated / lost / paid / deleted: excluídos
 */
async function seedPortfolio(seeded: Seeded) {
  const scope = scopeOf(seeded);
  await financial.upsertParties(scope, [
    { externalId: 'cli-maria', name: 'Maria Silva', document: '12345678900', active: true, profiles: ['CUSTOMER'] },
    { externalId: 'cli-joao', name: 'João Pereira', document: null, active: true, profiles: ['CUSTOMER'] },
  ]);
  await financial.upsertCategories(scope, [
    { externalId: 'cat-a', name: 'Mensalidades', type: 'REVENUE', parentExternalId: null },
  ]);
  await financial.upsertReceivables(scope, [
    installment({ externalId: 'prev-overdue', dueDate: '2026-10-15', unpaid: '300', externalPartyId: 'cli-maria' }),
    installment({
      externalId: 'cur-overdue',
      dueDate: '2026-11-05',
      unpaid: '120.50',
      externalPartyId: 'cli-joao',
      description: 'Mensalidade novembro',
      categoryExternalIds: ['cat-a'],
    }),
    installment({
      externalId: 'partial',
      dueDate: '2026-11-03',
      unpaid: '600',
      paid: '400',
      total: '1000',
      status: 'PARTIALLY_PAID',
      externalPartyId: 'cli-maria',
    }),
    installment({ externalId: 'due-today', dueDate: '2026-11-12', unpaid: '80', externalPartyId: 'cli-joao' }),
    installment({
      externalId: 'future',
      dueDate: '2026-11-25',
      unpaid: '200',
      description: null,
      categoryExternalIds: ['cat-a'],
    }),
    installment({ externalId: 'next-month', dueDate: '2026-12-10', unpaid: '50' }),
    installment({ externalId: 'renegotiated', dueDate: '2026-11-04', unpaid: '999', status: 'RENEGOTIATED' }),
    installment({ externalId: 'lost', dueDate: '2026-10-04', unpaid: '888', status: 'LOST' }),
    installment({ externalId: 'paid', dueDate: '2026-11-02', paid: '70', status: 'PAID' }),
    installment({ externalId: 'deleted', dueDate: '2026-11-06', unpaid: '777' }),
  ]);
  await prisma.receivable.updateMany({
    where: { tenantId: seeded.tenant.id, externalId: 'deleted' },
    data: { lifecycleStatus: 'DELETED' },
  });
}

async function get(app: Awaited<ReturnType<typeof buildApp>>, cookie: string, url: string) {
  const response = await app.inject({ method: 'GET', url, headers: { cookie } });
  return response;
}

async function collectPages(
  app: Awaited<ReturnType<typeof buildApp>>,
  cookie: string,
  baseUrl: string,
): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let guard = 0; guard < 50; guard += 1) {
    const url = cursor === null ? baseUrl : `${baseUrl}&cursor=${cursor}`;
    const response = await get(app, cookie, url);
    expect(response.statusCode).toBe(200);
    const body = response.json();
    ids.push(...body.data.map((item: { externalId: string }) => item.externalId));
    if (!body.pagination.hasMore) {
      return ids;
    }
    cursor = body.pagination.nextCursor;
  }
  throw new Error('paginação não terminou');
}

describe('GET /dashboard/receivables/titles', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: FIXED_NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejeita sem sessão, tenantId na query, plataforma sem suporte e parâmetros inválidos', async () => {
    const app = await buildTestApp();
    expect((await app.inject({ method: 'GET', url: '/dashboard/receivables/titles?scope=month' })).statusCode).toBe(401);

    const seeded = await seedConnected('rt-auth');
    const other = await seedConnected('rt-auth-other');
    const otherCenter = await prisma.costCenter.create({
      data: {
        tenantId: other.tenant.id,
        integrationId: other.integration.id,
        externalId: 'cc-x',
        code: 'X',
        name: 'Outro',
        active: true,
        syncedAt: new Date(),
      },
    });
    await createUser({ email: 'user-rt@mcf.test', role: 'USER', tenantId: seeded.tenant.id });
    await createUser({ email: 'admin-rt@mcf.test', role: 'ADMIN' });
    const cookie = await loginAs(app, 'user-rt@mcf.test');

    expect((await get(app, cookie, `/dashboard/receivables/titles?scope=month&tenantId=${other.tenant.id}`)).statusCode).toBe(400);
    for (const query of [
      '',
      'scope=all',
      'scope=overdue_global&month=2026-11',
      'scope=month&limit=0',
      'scope=month&limit=101',
      'scope=month&limit=abc',
      'scope=month&sort=amount',
      'scope=month&order=up',
      'scope=month&dueSituation=LATE',
      'scope=month&situation=overdue',
      'scope=month&cursor=@@@',
      'scope=month&cursor=eyJ2IjoxfQ',
      `scope=month&q=${'a'.repeat(101)}`,
    ]) {
      const response = await get(app, cookie, `/dashboard/receivables/titles?${query}`);
      expect(response.statusCode, query).toBe(400);
    }
    expect(
      (await get(app, cookie, `/dashboard/receivables/titles?scope=month&costCenter=${otherCenter.id}`)).statusCode,
    ).toBe(404);

    const adminCookie = await loginAs(app, 'admin-rt@mcf.test');
    expect((await get(app, adminCookie, '/dashboard/receivables/titles?scope=month')).statusCode).toBe(403);
  });

  it('scope=month: lista o card "A receber" com vencidos do mês, hoje (SP), futuros e parcial; reconcilia', async () => {
    const seeded = await seedConnected('rt-month');
    const other = await seedConnected('rt-month-other');
    await seedPortfolio(seeded);
    await financial.upsertReceivables(scopeOf(other), [
      installment({ externalId: 'secret', dueDate: '2026-11-05', unpaid: '99999' }),
    ]);
    await createUser({ email: 'user-rt-month@mcf.test', role: 'USER', tenantId: seeded.tenant.id });
    const app = await buildTestApp();
    const cookie = await loginAs(app, 'user-rt-month@mcf.test');

    const cash = (await get(app, cookie, `/dashboard/monthly-cash-flow?month=${MONTH}`)).json();
    const response = await get(app, cookie, `/dashboard/receivables/titles?scope=month&month=${MONTH}&limit=100`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    const body = response.json();

    expect(body.today).toBe('2026-11-12');
    expect(body.available).toBe(true);
    expect(body.amountBasis).toBe('INSTALLMENT');
    expect(body.data.map((item: { externalId: string }) => item.externalId)).toEqual([
      'partial',
      'cur-overdue',
      'due-today',
      'future',
    ]);
    expect(body.summary).toEqual({
      count: 4,
      amount: '1000.5',
      overdue: { count: 2, amount: '720.5' },
      dueToday: { count: 1, amount: '80' },
      upcoming: { count: 1, amount: '200' },
    });
    expect(body.summary.amount).toBe(cash.stock.receivables.open);
    expect(body.summary.overdue.amount).toBe(cash.stock.receivables.overdue);
    expect(body.summary.dueToday.amount).toBe(cash.stock.receivables.dueToday);
    expect(body.summary.upcoming.amount).toBe(cash.stock.receivables.upcoming);
    expect(body.reconciliation).toEqual({
      indicator: 'RECEIVABLE_OPEN_STOCK_MONTH',
      indicatorAmount: '1000.5',
      listedAmount: '1000.5',
      matches: true,
      delinquencyRate: null,
    });

    const partial = body.data[0];
    expect(partial).toMatchObject({
      customerName: 'Maria Silva',
      dueDate: '2026-11-03',
      situation: 'OVERDUE',
      overdueDays: 9,
      total: '1000',
      paid: '400',
      unpaid: '600',
      partiallyPaid: true,
    });
    expect(partial).not.toHaveProperty('document');
    expect(body.data[2]).toMatchObject({ externalId: 'due-today', situation: 'DUE_TODAY', overdueDays: null });
    expect(body.data[3]).toMatchObject({ externalId: 'future', customerName: null, description: null });
    expect(JSON.stringify(body)).not.toContain('12345678900');

    // Paginação de 1 em 1 cobre o mesmo conjunto, sem lacunas nem duplicidades.
    const paged = await collectPages(app, cookie, `/dashboard/receivables/titles?scope=month&month=${MONTH}&limit=1`);
    expect(paged).toEqual(['partial', 'cur-overdue', 'due-today', 'future']);

    // Filtros de situação e busca: totais do recorte intactos, filtered reflete o filtro.
    const today = (await get(app, cookie, `/dashboard/receivables/titles?scope=month&month=${MONTH}&dueSituation=DUE_TODAY`)).json();
    expect(today.data.map((item: { externalId: string }) => item.externalId)).toEqual(['due-today']);
    expect(today.summary.amount).toBe('1000.5');
    expect(today.filtered).toEqual({ count: 1, amount: '80' });
    const search = (await get(app, cookie, `/dashboard/receivables/titles?scope=month&month=${MONTH}&q=MENSALIDADE`)).json();
    expect(search.data.map((item: { externalId: string }) => item.externalId)).toEqual(['cur-overdue']);
    const byCustomer = (await get(app, cookie, `/dashboard/receivables/titles?scope=month&month=${MONTH}&q=joao&sort=unpaid&order=desc`)).json();
    expect(byCustomer.data.map((item: { externalId: string }) => item.externalId)).toEqual(['cur-overdue', 'due-today']);

    // Mês anterior: só vencidos daquele mês.
    const october = (await get(app, cookie, '/dashboard/receivables/titles?scope=month&month=2026-10')).json();
    expect(october.data.map((item: { externalId: string }) => item.externalId)).toEqual(['prev-overdue']);
    expect(october.summary.amount).toBe((await get(app, cookie, '/dashboard/monthly-cash-flow?month=2026-10')).json().stock.receivables.open);
  });

  it('scope=overdue_global: vencidos de toda a carteira, maiores atrasos primeiro; reconcilia com Vencido agora e Taxa D1', async () => {
    const seeded = await seedConnected('rt-global');
    const other = await seedConnected('rt-global-other');
    await seedPortfolio(seeded);
    await financial.upsertReceivables(scopeOf(other), [
      installment({ externalId: 'secret', dueDate: '2026-10-01', unpaid: '99999' }),
    ]);
    await createUser({ email: 'super-rt@mcf.test', role: 'SUPER_ADMIN' });
    const app = await buildTestApp();
    const cookie = await loginAs(app, 'super-rt@mcf.test');
    const enter = await app.inject({
      method: 'POST',
      url: '/auth/support/enter',
      headers: { cookie, 'user-agent': 'receivable-titles-support' },
      payload: { tenantId: seeded.tenant.id },
    });
    expect(enter.statusCode).toBe(200);

    const cash = (await get(app, cookie, `/dashboard/monthly-cash-flow?month=${MONTH}`)).json();
    const overview = (await get(app, cookie, '/dashboard/overview')).json();
    const body = (await get(app, cookie, '/dashboard/receivables/titles?scope=overdue_global')).json();

    expect(body.monthKey).toBeNull();
    expect(body.sort).toBe('overdueDays');
    expect(body.order).toBe('desc');
    expect(body.data.map((item: { externalId: string; overdueDays: number }) => [item.externalId, item.overdueDays])).toEqual([
      ['prev-overdue', 28],
      ['partial', 9],
      ['cur-overdue', 7],
    ]);
    expect(body.summary.amount).toBe('1020.5');
    expect(body.summary.amount).toBe(cash.overdue.receivables);
    expect(body.summary.amount).toBe(overview.delinquency.overdueUnpaid);
    expect(body.summary.dueToday.count).toBe(0);
    expect(body.summary.upcoming.count).toBe(0);
    expect(body.reconciliation).toMatchObject({
      indicator: 'RECEIVABLE_OVERDUE_GLOBAL',
      matches: true,
      delinquencyRate: 'EQUIVALENT',
    });
    expect(JSON.stringify(body)).not.toContain('secret');

    const paged = await collectPages(app, cookie, '/dashboard/receivables/titles?scope=overdue_global&limit=2');
    expect(paged).toEqual(['prev-overdue', 'partial', 'cur-overdue']);

    // Mudar o mês do card não altera o recorte global.
    const sameWithCategoryFree = (await get(app, cookie, '/dashboard/receivables/titles?scope=overdue_global&sort=dueDate&order=asc')).json();
    expect(sameWithCategoryFree.summary.amount).toBe('1020.5');
  });

  it('categoria: recorta os dois escopos como os indicadores; taxa D1 não se aplica', async () => {
    const seeded = await seedConnected('rt-category');
    await seedPortfolio(seeded);
    await createUser({ email: 'user-rt-cat@mcf.test', role: 'USER', tenantId: seeded.tenant.id });
    const app = await buildTestApp();
    const cookie = await loginAs(app, 'user-rt-cat@mcf.test');
    const category = await prisma.financialCategory.findFirstOrThrow({
      where: { tenantId: seeded.tenant.id, externalId: 'cat-a' },
    });

    const cash = (await get(app, cookie, `/dashboard/monthly-cash-flow?month=${MONTH}&category=${category.id}`)).json();
    const month = (await get(app, cookie, `/dashboard/receivables/titles?scope=month&month=${MONTH}&category=${category.id}`)).json();
    expect(month.data.map((item: { externalId: string }) => item.externalId)).toEqual(['cur-overdue', 'future']);
    expect(month.data[0].categoryNames).toEqual(['Mensalidades']);
    expect(month.summary.amount).toBe(cash.stock.receivables.open);

    const global = (await get(app, cookie, `/dashboard/receivables/titles?scope=overdue_global&category=${category.id}`)).json();
    expect(global.data.map((item: { externalId: string }) => item.externalId)).toEqual(['cur-overdue']);
    expect(global.summary.amount).toBe(cash.overdue.receivables);
    expect(global.reconciliation.delinquencyRate).toBe('NOT_APPLICABLE');
  });

  it('centro de custo: parte do centro, indisponível como o indicador e sem equivalência D1 com parcial', async () => {
    const seeded = await seedConnected('rt-center');
    await seedPortfolio(seeded);
    const scope = scopeOf(seeded);
    const center = async (code: string) =>
      prisma.costCenter.create({
        data: {
          tenantId: seeded.tenant.id,
          integrationId: seeded.integration.id,
          externalId: `cc-${code}`,
          code,
          name: `Centro ${code}`,
          active: true,
          syncedAt: scope.syncedAt,
        },
      });
    const [single, fullPartial, splitA, splitB] = await Promise.all([
      center('S'),
      center('F'),
      center('A'),
      center('B'),
    ]);
    const byExternal = async (externalId: string) =>
      prisma.receivable.findFirstOrThrow({ where: { tenantId: seeded.tenant.id, externalId } });
    const [curOverdue, partial] = await Promise.all([byExternal('cur-overdue'), byExternal('partial')]);
    await prisma.receivable.updateMany({
      where: { id: { in: [curOverdue.id, partial.id] } },
      data: { costCenterDetailStatus: 'FETCHED' },
    });
    await prisma.installmentCostCenterAllocation.createMany({
      data: [
        { tenantId: seeded.tenant.id, receivableId: curOverdue.id, costCenterId: single.id, amount: new Prisma.Decimal('120.50'), syncedAt: scope.syncedAt },
        { tenantId: seeded.tenant.id, receivableId: partial.id, costCenterId: fullPartial.id, amount: new Prisma.Decimal('1000'), syncedAt: scope.syncedAt },
        { tenantId: seeded.tenant.id, receivableId: partial.id, costCenterId: splitA.id, amount: new Prisma.Decimal('600'), syncedAt: scope.syncedAt },
        { tenantId: seeded.tenant.id, receivableId: partial.id, costCenterId: splitB.id, amount: new Prisma.Decimal('400'), syncedAt: scope.syncedAt },
      ],
    });
    await createUser({ email: 'user-rt-cc@mcf.test', role: 'USER', tenantId: seeded.tenant.id });
    const app = await buildTestApp();
    const cookie = await loginAs(app, 'user-rt-cc@mcf.test');

    // Centro com título integral sem pagamento: disponível, reconcilia, D1 equivalente.
    const cashSingle = (await get(app, cookie, `/dashboard/monthly-cash-flow?month=${MONTH}&costCenter=${single.id}`)).json();
    const monthSingle = (await get(app, cookie, `/dashboard/receivables/titles?scope=month&month=${MONTH}&costCenter=${single.id}`)).json();
    expect(monthSingle.amountBasis).toBe('COST_CENTER_SHARE');
    expect(monthSingle.summary.amount).toBe(cashSingle.stock.receivables.open);
    const globalSingle = (await get(app, cookie, `/dashboard/receivables/titles?scope=overdue_global&costCenter=${single.id}`)).json();
    expect(globalSingle.summary.amount).toBe(cashSingle.overdue.receivables);
    expect(globalSingle.reconciliation.delinquencyRate).toBe('EQUIVALENT');

    // Centro integral de título parcial: listagem reconcilia com "Vencido agora",
    // mas a Taxa D1 usa o valor alocado (1000) — sem equivalência comprovada.
    const cashFull = (await get(app, cookie, `/dashboard/monthly-cash-flow?month=${MONTH}&costCenter=${fullPartial.id}`)).json();
    const globalFull = (await get(app, cookie, `/dashboard/receivables/titles?scope=overdue_global&costCenter=${fullPartial.id}`)).json();
    expect(globalFull.data[0]).toMatchObject({ externalId: 'partial', unpaid: '600', total: '1000', paid: '400' });
    expect(globalFull.summary.amount).toBe(cashFull.overdue.receivables);
    expect(globalFull.reconciliation.matches).toBe(true);
    expect(globalFull.reconciliation.delinquencyRate).toBe('NOT_PROVEN');
    const overviewFull = (await get(app, cookie, `/dashboard/overview?costCenter=${fullPartial.id}`)).json();
    expect(overviewFull.delinquency.overdueUnpaid).not.toBe(globalFull.summary.amount);

    // Multi-centro com pagamento parcial: indicador indisponível => listagem indisponível.
    const cashSplit = (await get(app, cookie, `/dashboard/monthly-cash-flow?month=${MONTH}&costCenter=${splitA.id}`)).json();
    expect(cashSplit.stock.receivables.open).toBeNull();
    expect(cashSplit.overdue.receivables).toBeNull();
    for (const scopeName of ['month', 'overdue_global']) {
      const monthParam = scopeName === 'month' ? `&month=${MONTH}` : '';
      const unavailable = (await get(app, cookie, `/dashboard/receivables/titles?scope=${scopeName}${monthParam}&costCenter=${splitA.id}`)).json();
      expect(unavailable).toMatchObject({
        available: false,
        summary: null,
        filtered: null,
        reconciliation: null,
        data: [],
        pagination: { nextCursor: null, hasMore: false },
      });
    }
  });
});
