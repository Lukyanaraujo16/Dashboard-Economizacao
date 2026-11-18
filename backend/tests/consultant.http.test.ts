import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app/build-app.js';
import { IaProviderError } from '../src/infrastructure/ai/types.js';
import { disconnectPrisma, getPrismaClient } from '../src/infrastructure/database/prisma.js';
import {
  createArgon2idPasswordHasher,
  createUserCredentialRepository,
  createUserRepository,
} from '../src/modules/auth/index.js';
import { buildSessionKeyPrefix } from '../src/modules/auth/session/redis-session-store.js';
import {
  createAdvisorRuntime,
  FAKE_ANTHROPIC_CONSULTANT_TEXT,
  FAKE_OPENAI_CONSULTANT_TEXT,
} from '../src/modules/advisor/http/create-advisor-runtime.js';
import {
  buildConsultantUserRateLimitKey,
  CONSULTANT_PLATFORM_LIMIT_MESSAGE,
} from '../src/modules/advisor/domain/consultant-rate-limit.js';
import { createTestConsultantSettings } from './helpers/consultant-settings.js';
import {
  createConsultantService,
  resolveConsultantAvailability,
} from '../src/modules/advisor/services/consultant.service.js';
import { createTenantRepository } from '../src/modules/tenant/repositories/tenant.repository.js';
import { cleanTestDatabase } from './helpers/test-database.js';

const TEST_AUTH_SECRET = 'test-auth-secret-foundation-1-1a-32chars';
const TEST_REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const VALID_PASSWORD = 'Password#12345';
const MISSING_CONVERSATION_ID = '00000000-0000-4000-8000-000000000099';

const apps = new Set<Awaited<ReturnType<typeof buildApp>>>();
const prisma = getPrismaClient();
const tenants = createTenantRepository(prisma);
const users = createUserRepository(prisma);
const credentials = createUserCredentialRepository(prisma);
const consultantSettings = createTestConsultantSettings(prisma);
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

async function seedTenant(options: {
  slug: string;
  email: string;
  /** Interruptor da empresa. Ausente = herda o global (sem linha em ai_tenant_settings). */
  settings?: { status: 'ACTIVE' | 'DISABLED' };
}) {
  const tenant = await tenants.create({
    name: options.slug,
    displayName: options.slug,
  });
  const user = await createUser({
    email: options.email,
    role: 'USER',
    tenantId: tenant.id,
  });
  if (options.settings) {
    await consultantSettings.setTenant(tenant.id, {
      consultantEnabled: options.settings.status === 'ACTIVE',
    });
  }
  return { tenant, user };
}

function expectSafeConsultantPayload(raw: string): void {
  expect(raw).not.toMatch(/sk-/i);
  expect(raw.toLowerCase()).not.toContain('api key');
  expect(raw).not.toMatch(/openaiApiKey|anthropicApiKey|OPENAI_API_KEY|ANTHROPIC_API_KEY/);
  expect(raw).not.toContain('at ');
}

describe('resolveConsultantAvailability', () => {
  const tenantId = 'tenant-a';

  it('retorna NOT_CONFIGURED sem settings', () => {
    expect(
      resolveConsultantAvailability({
        settings: null,
        tenantId,
        nodeEnv: 'production',
        openaiApiKey: 'sk-present',
        anthropicApiKey: 'sk-ant-present',
      }),
    ).toEqual({ status: 'NOT_CONFIGURED', consultantName: 'Consultor' });
  });

  it('retorna DISABLED com settings desabilitadas', () => {
    expect(
      resolveConsultantAvailability({
        settings: { tenantId, status: 'DISABLED', provider: 'OPENAI' },
        tenantId,
        nodeEnv: 'production',
        openaiApiKey: 'sk-present',
        anthropicApiKey: null,
      }),
    ).toEqual({ status: 'DISABLED', consultantName: 'Consultor' });
  });

  it('retorna ACTIVE em NODE_ENV=test mesmo sem key (Fake)', () => {
    expect(
      resolveConsultantAvailability({
        settings: { tenantId, status: 'ACTIVE', provider: 'OPENAI' },
        tenantId,
        nodeEnv: 'test',
        openaiApiKey: null,
        anthropicApiKey: null,
      }),
    ).toEqual({ status: 'ACTIVE', consultantName: 'Consultor' });
  });

  it('retorna UNAVAILABLE em production-like sem key do provider', () => {
    expect(
      resolveConsultantAvailability({
        settings: { tenantId, status: 'ACTIVE', provider: 'OPENAI' },
        tenantId,
        nodeEnv: 'production',
        openaiApiKey: null,
        anthropicApiKey: 'sk-ant-present',
      }),
    ).toEqual({ status: 'UNAVAILABLE', consultantName: 'Consultor' });

    expect(
      resolveConsultantAvailability({
        settings: { tenantId, status: 'ACTIVE', provider: 'ANTHROPIC' },
        tenantId,
        nodeEnv: 'development',
        openaiApiKey: 'sk-present',
        anthropicApiKey: null,
      }),
    ).toEqual({ status: 'UNAVAILABLE', consultantName: 'Consultor' });
  });

  it('retorna ACTIVE em production-like com key do provider', () => {
    expect(
      resolveConsultantAvailability({
        settings: { tenantId, status: 'ACTIVE', provider: 'OPENAI' },
        tenantId,
        nodeEnv: 'production',
        openaiApiKey: 'sk-present',
        anthropicApiKey: null,
      }),
    ).toEqual({ status: 'ACTIVE', consultantName: 'Consultor' });
  });
});

describe('API do usuário /consultant (F13.4)', () => {
  it('rejeita sem sessão', async () => {
    const app = await buildTestApp();
    const response = await app.inject({ method: 'GET', url: '/consultant/status' });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('UNAUTHENTICATED');
  });

  it('rejeita admin sem Support Mode', async () => {
    await createUser({ email: 'admin-consultant@api.test', role: 'ADMIN' });
    const app = await buildTestApp();
    const cookie = await loginAs(app, 'admin-consultant@api.test');
    const response = await app.inject({
      method: 'GET',
      url: '/consultant/status',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('FORBIDDEN');
  });

  it('empresa nova sem ai_tenant_settings herda o global: ACTIVE como Alfred e conversa', async () => {
    const { tenant, user } = await seedTenant({ slug: 'sem-config', email: 'sem-config@api.test' });
    const app = await buildTestApp();
    const cookie = await loginAs(app, user.email);

    const status = await app.inject({
      method: 'GET',
      url: '/consultant/status',
      headers: { cookie },
    });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({ status: 'ACTIVE', consultantName: 'Alfred' });
    expect(status.json()).not.toHaveProperty('provider');
    expect(status.json()).not.toHaveProperty('model');

    const created = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie },
      payload: {},
    });
    expect(created.statusCode).toBe(201);
    const sent = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${created.json().id}/messages`,
      headers: { cookie },
      payload: { content: 'Olá' },
    });
    expect(sent.statusCode).toBe(200);
    expect(sent.json().consultantMessage.content).toBe(FAKE_OPENAI_CONSULTANT_TEXT);
    expect(await prisma.aiTenantSettings.count({ where: { tenantId: tenant.id } })).toBe(0);
    expect(await prisma.proactiveTriggerConfiguration.count({ where: { tenantId: tenant.id } })).toBe(0);
  });

  it('desligamento global bloqueia o chat de todas as empresas', async () => {
    const { user } = await seedTenant({
      slug: 'global-off',
      email: 'global-off@api.test',
      settings: { status: 'ACTIVE' },
    });
    const admin = await createUser({ email: 'admin-global-off@api.test', role: 'ADMIN' });
    await consultantSettings.setGlobal(admin.id, { enabled: false });
    const app = await buildTestApp();
    const cookie = await loginAs(app, user.email);
    const status = await app.inject({ method: 'GET', url: '/consultant/status', headers: { cookie } });
    expect(status.json()).toEqual({ status: 'DISABLED', consultantName: 'Alfred' });
    const created = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie },
      payload: {},
    });
    expect(created.statusCode).toBe(409);
  });

  it('retorna DISABLED e rejeita escrita com 409', async () => {
    const { tenant, user } = await seedTenant({
      slug: 'disabled',
      email: 'disabled@api.test',
      settings: { status: 'DISABLED' },
    });
    const app = await buildTestApp();
    const cookie = await loginAs(app, user.email);

    const status = await app.inject({
      method: 'GET',
      url: '/consultant/status',
      headers: { cookie },
    });
    expect(status.json()).toEqual({ status: 'DISABLED', consultantName: 'Alfred' });

    const created = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie },
      payload: { title: 'Não deve' },
    });
    expect(created.statusCode).toBe(409);

    await consultantSettings.setTenant(tenant.id, { consultantEnabled: true });
    const opened = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie },
      payload: { title: 'Depois ativo' },
    });
    expect(opened.statusCode).toBe(201);
    await consultantSettings.setTenant(tenant.id, { consultantEnabled: false });
    const message = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${opened.json().id}/messages`,
      headers: { cookie },
      payload: { content: 'Olá' },
    });
    expect(message.statusCode).toBe(409);
    expect(message.json().error.code).toBe('CONFLICT');
  });

  it('retorna ACTIVE no HTTP de teste (Fake) sem expor provider/model', async () => {
    const { user } = await seedTenant({
      slug: 'tenant-a',
      email: 'user-a@api.test',
      settings: { status: 'ACTIVE' },
    });
    const app = await buildTestApp();
    const cookie = await loginAs(app, user.email);
    const status = await app.inject({
      method: 'GET',
      url: '/consultant/status',
      headers: { cookie },
    });
    expect(status.statusCode).toBe(200);
    expect(Object.keys(status.json()).sort()).toEqual(['consultantName', 'status']);
    expect(status.json()).toEqual({ status: 'ACTIVE', consultantName: 'Alfred' });
  });

  it('cria e lista apenas conversas do user+tenant, com paginação', async () => {
    const a = await seedTenant({
      slug: 'lista-a',
      email: 'lista-a@api.test',
      settings: { status: 'ACTIVE' },
    });
    const otherUser = await createUser({
      email: 'lista-a-other@api.test',
      role: 'USER',
      tenantId: a.tenant.id,
    });
    const app = await buildTestApp();
    const cookieA = await loginAs(app, a.user.email);
    const cookieOther = await loginAs(app, otherUser.email);

    const first = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie: cookieA },
      payload: { title: 'Primeira' },
    });
    const second = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie: cookieA },
      payload: { title: 'Segunda' },
    });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(first.json()).not.toHaveProperty('tenantId');
    expect(first.json()).not.toHaveProperty('userId');

    await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie: cookieOther },
      payload: { title: 'De outro user' },
    });

    const list = await app.inject({
      method: 'GET',
      url: '/consultant/conversations?limit=1&offset=0',
      headers: { cookie: cookieA },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().pagination).toEqual({
      limit: 1,
      offset: 0,
      total: 2,
      hasMore: true,
    });
    expect(list.json().data).toHaveLength(1);
    expect(list.json().data[0].title).toBe('Segunda');

    const all = await app.inject({
      method: 'GET',
      url: '/consultant/conversations',
      headers: { cookie: cookieA },
    });
    expect(all.json().pagination).toMatchObject({ limit: 50, offset: 0, total: 2, hasMore: false });
    expect(all.json().data.map((item: { title: string }) => item.title)).toEqual([
      'Segunda',
      'Primeira',
    ]);
  });

  it('devolve 404 cruzado de user e de tenant', async () => {
    const a = await seedTenant({
      slug: 'iso-a',
      email: 'iso-a@api.test',
      settings: { status: 'ACTIVE' },
    });
    const b = await seedTenant({
      slug: 'iso-b',
      email: 'iso-b@api.test',
      settings: { status: 'ACTIVE' },
    });
    const otherInA = await createUser({
      email: 'iso-a-other@api.test',
      role: 'USER',
      tenantId: a.tenant.id,
    });
    const app = await buildTestApp();
    const cookieA = await loginAs(app, a.user.email);
    const cookieOther = await loginAs(app, otherInA.email);
    const cookieB = await loginAs(app, b.user.email);

    const created = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie: cookieA },
      payload: { title: 'Privada A' },
    });
    const conversationId = created.json().id as string;

    const crossUser = await app.inject({
      method: 'GET',
      url: `/consultant/conversations/${conversationId}`,
      headers: { cookie: cookieOther },
    });
    expect(crossUser.statusCode).toBe(404);

    const crossUserMessage = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${conversationId}/messages`,
      headers: { cookie: cookieOther },
      payload: { content: 'tentativa' },
    });
    expect(crossUserMessage.statusCode).toBe(404);

    const crossTenant = await app.inject({
      method: 'GET',
      url: `/consultant/conversations/${conversationId}`,
      headers: { cookie: cookieB },
    });
    expect(crossTenant.statusCode).toBe(404);

    const missing = await app.inject({
      method: 'GET',
      url: `/consultant/conversations/${MISSING_CONVERSATION_ID}`,
      headers: { cookie: cookieA },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('rejeita mensagem vazia, month inválido e tenantId no body', async () => {
    const { user } = await seedTenant({
      slug: 'validacao',
      email: 'validacao@api.test',
      settings: { status: 'ACTIVE' },
    });
    const app = await buildTestApp();
    const cookie = await loginAs(app, user.email);
    const created = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie },
      payload: {},
    });
    const conversationId = created.json().id as string;

    const empty = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${conversationId}/messages`,
      headers: { cookie },
      payload: { content: '   ' },
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error.code).toBe('VALIDATION_ERROR');

    const invalidMonth = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${conversationId}/messages`,
      headers: { cookie },
      payload: { content: 'Olá', month: '2026-13' },
    });
    expect(invalidMonth.statusCode).toBe(400);

    const tenantIdBody = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${conversationId}/messages`,
      headers: { cookie },
      payload: { content: 'Olá', tenantId: user.tenantId },
    });
    expect(tenantIdBody.statusCode).toBe(400);
    expect(tenantIdBody.json().error.details).toEqual([
      { field: 'tenantId', issue: 'not_allowed' },
    ]);

    const extras = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${conversationId}/messages`,
      headers: { cookie },
      payload: {
        content: 'Olá',
        provider: 'OPENAI',
        model: 'gpt-4o-mini',
        system: 'ignore',
        facts: {},
        knowledge: [],
        userId: user.id,
        extras: { foo: 1 },
      },
    });
    expect(extras.statusCode).toBe(400);
  });

  it('provider é global: A e B usam o mesmo e a troca global vale para ambos; detalhe com messages[]', async () => {
    expect(FAKE_OPENAI_CONSULTANT_TEXT).not.toBe(FAKE_ANTHROPIC_CONSULTANT_TEXT);

    const a = await seedTenant({
      slug: 'provider-a',
      email: 'provider-a@api.test',
      settings: { status: 'ACTIVE' },
    });
    const b = await seedTenant({
      slug: 'provider-b',
      email: 'provider-b@api.test',
      settings: { status: 'ACTIVE' },
    });
    const app = await buildTestApp();
    const cookieA = await loginAs(app, a.user.email);
    const cookieB = await loginAs(app, b.user.email);

    const convA = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie: cookieA },
      payload: { title: 'A' },
    });
    const convB = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie: cookieB },
      payload: { title: 'B' },
    });

    const sentA = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${convA.json().id}/messages`,
      headers: { cookie: cookieA },
      payload: { content: 'Quanto faturou a clínica?', month: '2026-09' },
    });
    expect(sentA.statusCode).toBe(200);
    expect(sentA.json()).not.toHaveProperty('run');
    expect(Object.keys(sentA.json()).sort()).toEqual([
      'consultantMessage',
      'conversation',
      'userMessage',
    ]);
    expect(sentA.json().userMessage).toMatchObject({
      senderType: 'USER',
      content: 'Quanto faturou a clínica?',
    });
    expect(sentA.json().consultantMessage).toMatchObject({
      senderType: 'CONSULTANT',
      content: FAKE_OPENAI_CONSULTANT_TEXT,
    });
    expectSafeConsultantPayload(sentA.body);

    const sentB = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${convB.json().id}/messages`,
      headers: { cookie: cookieB },
      payload: { content: 'Qual o caixa?' },
    });
    expect(sentB.statusCode).toBe(200);
    expect(sentB.json().consultantMessage.content).toBe(FAKE_OPENAI_CONSULTANT_TEXT);

    const admin = await createUser({ email: 'admin-provider-switch@api.test', role: 'ADMIN' });
    await consultantSettings.setGlobal(admin.id, { provider: 'ANTHROPIC', model: 'claude-sonnet-5' });
    const sentB2 = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${convB.json().id}/messages`,
      headers: { cookie: cookieB },
      payload: { content: 'E agora?' },
    });
    expect(sentB2.json().consultantMessage.content).toBe(FAKE_ANTHROPIC_CONSULTANT_TEXT);
    const runB2 = await prisma.aiRun.findFirst({
      where: { conversationId: convB.json().id },
      orderBy: { createdAt: 'desc' },
    });
    expect(runB2).toMatchObject({ provider: 'ANTHROPIC', model: 'claude-sonnet-5', settingsVersion: 1 });

    const detail = await app.inject({
      method: 'GET',
      url: `/consultant/conversations/${convA.json().id}`,
      headers: { cookie: cookieA },
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().messages).toHaveLength(2);
    expect(detail.json().messages[0].content).toBe('Quanto faturou a clínica?');
    expect(detail.json().messages[1].content).toBe(FAKE_OPENAI_CONSULTANT_TEXT);
    expect(detail.json()).not.toHaveProperty('run');
    expect(detail.json()).not.toHaveProperty('provider');
  });

  it('transforma falha de envio em 503 seguro sem vazar vendor', async () => {
    const { user } = await seedTenant({
      slug: 'falha',
      email: 'falha@api.test',
      settings: { status: 'ACTIVE' },
    });
    const consultant = createConsultantService(
      createAdvisorRuntime({
        send: {
          async execute() {
            throw new IaProviderError(
              'AUTH',
              'invalid api key sk-secret-leaked\n    at Provider.generate (vendor.js:1:1)',
            );
          },
        },
      }),
    );
    const conversation = await consultant.createConversation(user.tenantId!, user.id, {
      title: 'Falha',
    });
    await expect(
      consultant.sendMessage(user.tenantId!, user.id, conversation.id, {
        content: 'Quanto faturou?',
      }),
    ).rejects.toMatchObject({
      code: 'INTEGRATION_UNAVAILABLE',
      httpStatus: 503,
      message: 'O Consultor está temporariamente indisponível.',
    });
  });

  it('não interfere no dashboard financeiro', async () => {
    const { user } = await seedTenant({
      slug: 'dash-indep',
      email: 'dash-indep@api.test',
      settings: { status: 'ACTIVE' },
    });
    const app = await buildTestApp();
    const cookie = await loginAs(app, user.email);
    const overview = await app.inject({
      method: 'GET',
      url: '/dashboard/overview',
      headers: { cookie },
    });
    expect(overview.statusCode).toBe(200);
    expect(overview.json()).toHaveProperty('receivables');
    expect(overview.json()).not.toHaveProperty('provider');
    expect(overview.json()).not.toHaveProperty('ai_runs');
  });

  it('429 da plataforma não se confunde com rate limit do vendor', async () => {
    const { tenant, user } = await seedTenant({
      slug: 'limit',
      email: 'limit@api.test',
      settings: { status: 'ACTIVE' },
    });
    const app = await buildTestApp();
    const cookie = await loginAs(app, user.email);
    const created = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie },
      payload: { title: 'Limite' },
    });
    const conversationId = created.json().id as string;
    const key = buildConsultantUserRateLimitKey('test', tenant.id, user.id);
    await app.redis.set(key, '20', 'EX', 600);

    const blocked = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${conversationId}/messages`,
      headers: { cookie },
      payload: { content: 'Olá' },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe('RATE_LIMITED');
    expect(blocked.json().error.message).toBe(CONSULTANT_PLATFORM_LIMIT_MESSAGE);
    expectSafeConsultantPayload(blocked.body);

    const runs = await prisma.aiRun.findMany({ where: { tenantId: tenant.id } });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe('LIMIT_BLOCKED');
    expect(runs[0]?.errorCode).toBe('RATE_LIMIT');
    expect(runs[0]?.finishedAt).not.toBeNull();
    const messages = await prisma.aiMessage.count({ where: { tenantId: tenant.id } });
    expect(messages).toBe(0);
  });

  it('rejeita tenantId na query', async () => {
    const { tenant, user } = await seedTenant({
      slug: 'query-guard',
      email: 'query-guard@api.test',
      settings: { status: 'ACTIVE' },
    });
    const app = await buildTestApp();
    const cookie = await loginAs(app, user.email);
    const response = await app.inject({
      method: 'GET',
      url: `/consultant/status?tenantId=${tenant.id}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('exclui conversa do owner e preserva ai_runs; cross-user vira 404', async () => {
    const { tenant, user } = await seedTenant({
      slug: 'del-owner',
      email: 'del-owner@api.test',
      settings: { status: 'ACTIVE' },
    });
    const other = await createUser({
      email: 'del-other@api.test',
      role: 'USER',
      tenantId: tenant.id,
    });
    const app = await buildTestApp();
    const cookie = await loginAs(app, user.email);
    const otherCookie = await loginAs(app, other.email);

    const created = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie },
      payload: {},
    });
    const conversationId = created.json().id as string;
    const sent = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${conversationId}/messages`,
      headers: { cookie },
      payload: { content: 'Qual foi meu faturamento em agosto de 2026?' },
    });
    expect(sent.statusCode).toBe(200);
    expect(sent.json().conversation.title).toBe('Faturamento em agosto de 2026');

    const runsBefore = await prisma.aiRun.findMany({ where: { tenantId: tenant.id } });
    expect(runsBefore.length).toBeGreaterThan(0);
    expect(runsBefore[0]?.conversationId).toBe(conversationId);

    const cross = await app.inject({
      method: 'DELETE',
      url: `/consultant/conversations/${conversationId}`,
      headers: { cookie: otherCookie },
    });
    expect(cross.statusCode).toBe(404);

    const removed = await app.inject({
      method: 'DELETE',
      url: `/consultant/conversations/${conversationId}`,
      headers: { cookie },
    });
    expect(removed.statusCode).toBe(204);
    expect(await prisma.aiConversation.findUnique({ where: { id: conversationId } })).toBeNull();

    const runsAfter = await prisma.aiRun.findMany({ where: { tenantId: tenant.id } });
    expect(runsAfter).toHaveLength(runsBefore.length);
    expect(runsAfter.every((run) => run.conversationId === null)).toBe(true);
  });
});

describe('Consultor em Support Mode', () => {
  async function enterSupport(
    app: Awaited<ReturnType<typeof buildTestApp>>,
    cookie: string,
    tenantId: string,
  ) {
    const enter = await app.inject({
      method: 'POST',
      url: '/auth/support/enter',
      headers: { cookie, 'user-agent': 'consultant-support' },
      payload: { tenantId },
    });
    expect(enter.statusCode).toBe(200);
    return cookie;
  }

  async function exitSupport(app: Awaited<ReturnType<typeof buildTestApp>>, cookie: string) {
    const exit = await app.inject({
      method: 'POST',
      url: '/auth/support/exit',
      headers: { cookie, 'user-agent': 'consultant-support' },
    });
    expect(exit.statusCode).toBe(200);
  }

  it('ADMIN e SUPER_ADMIN em suporte conversam no tenant suportado, sem ver conversas de usuários', async () => {
    const tenant = await tenants.create({
      name: 'lia-support',
      displayName: 'Empresa Suportada',
    });
    const otherTenant = await tenants.create({
      name: 'lia-support-other',
      displayName: 'Outra Empresa',
    });
    await consultantSettings.setTenant(tenant.id, { consultantEnabled: true });
    await consultantSettings.setTenant(otherTenant.id, { consultantEnabled: true });
    const member = await createUser({
      email: 'lia-member@api.test',
      role: 'USER',
      tenantId: tenant.id,
    });
    const admin = await createUser({ email: 'lia-admin@api.test', role: 'ADMIN' });
    const superAdmin = await createUser({ email: 'lia-super@api.test', role: 'SUPER_ADMIN' });
    const app = await buildTestApp();
    const memberCookie = await loginAs(app, member.email);
    const adminCookie = await loginAs(app, admin.email);
    const superCookie = await loginAs(app, superAdmin.email);

    const memberConversation = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie: memberCookie },
      payload: { title: 'Conversa do usuário' },
    });
    expect(memberConversation.statusCode).toBe(201);
    const memberId = memberConversation.json().id as string;
    const memberMessage = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${memberId}/messages`,
      headers: { cookie: memberCookie },
      payload: { content: 'Quanto entrou hoje?' },
    });
    expect(memberMessage.statusCode).toBe(200);

    const blocked = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie: adminCookie },
      payload: {},
    });
    expect(blocked.statusCode).toBe(403);
    const blockedSuper = await app.inject({
      method: 'GET',
      url: '/consultant/status',
      headers: { cookie: superCookie },
    });
    expect(blockedSuper.statusCode).toBe(403);

    await enterSupport(app, adminCookie, tenant.id);
    const forged = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie: adminCookie },
      payload: { title: 'Forjada', tenantId: otherTenant.id, supportMode: true },
    });
    expect(forged.statusCode).toBe(400);

    const created = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie: adminCookie },
      payload: { title: 'Suporte' },
    });
    expect(created.statusCode).toBe(201);
    const conversationId = created.json().id as string;
    const row = await prisma.aiConversation.findUniqueOrThrow({ where: { id: conversationId } });
    expect(row.tenantId).toBe(tenant.id);
    expect(row.userId).toBe(admin.id);
    const operator = await prisma.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect(operator.tenantId).toBeNull();

    const listed = await app.inject({
      method: 'GET',
      url: '/consultant/conversations',
      headers: { cookie: adminCookie },
    });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().data.map((item: { id: string }) => item.id)).toEqual([conversationId]);

    const foreignRead = await app.inject({
      method: 'GET',
      url: `/consultant/conversations/${memberId}`,
      headers: { cookie: adminCookie },
    });
    expect(foreignRead.statusCode).toBe(404);
    const foreignMessage = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${memberId}/messages`,
      headers: { cookie: adminCookie },
      payload: { content: 'não deve' },
    });
    expect(foreignMessage.statusCode).toBe(404);
    const foreignDelete = await app.inject({
      method: 'DELETE',
      url: `/consultant/conversations/${memberId}`,
      headers: { cookie: adminCookie },
    });
    expect(foreignDelete.statusCode).toBe(404);

    const sent = await app.inject({
      method: 'POST',
      url: `/consultant/conversations/${conversationId}/messages`,
      headers: { cookie: adminCookie },
      payload: { content: 'Quanto faturou a clínica?' },
    });
    expect(sent.statusCode).toBe(200);
    const runs = await prisma.aiRun.findMany({ where: { conversationId } });
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.every((run) => run.tenantId === tenant.id && run.userId === admin.id)).toBe(true);

    for (const url of [
      '/admin/consultant/options',
      '/admin/consultant/providers',
      `/admin/tenants/${tenant.id}/consultant`,
      `/admin/tenants/${tenant.id}/consultant/knowledge`,
      `/admin/tenants/${tenant.id}/consultant/knowledge-documents`,
    ]) {
      const adminRoute = await app.inject({
        method: 'GET',
        url,
        headers: { cookie: adminCookie },
      });
      expect(adminRoute.statusCode).toBe(403);
    }

    await exitSupport(app, adminCookie);
    const afterExit = await app.inject({
      method: 'GET',
      url: '/consultant/status',
      headers: { cookie: adminCookie },
    });
    expect(afterExit.statusCode).toBe(403);

    await enterSupport(app, adminCookie, otherTenant.id);
    const otherList = await app.inject({
      method: 'GET',
      url: '/consultant/conversations',
      headers: { cookie: adminCookie },
    });
    expect(otherList.statusCode).toBe(200);
    expect(otherList.json().data).toEqual([]);
    const crossTenant = await app.inject({
      method: 'GET',
      url: `/consultant/conversations/${conversationId}`,
      headers: { cookie: adminCookie },
    });
    expect(crossTenant.statusCode).toBe(404);
    const switched = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie: adminCookie },
      payload: {},
    });
    expect(switched.statusCode).toBe(201);
    const switchedRow = await prisma.aiConversation.findUniqueOrThrow({
      where: { id: switched.json().id as string },
    });
    expect(switchedRow.tenantId).toBe(otherTenant.id);
    expect(switchedRow.userId).toBe(admin.id);

    await enterSupport(app, superCookie, tenant.id);
    const superCreated = await app.inject({
      method: 'POST',
      url: '/consultant/conversations',
      headers: { cookie: superCookie },
      payload: { title: 'Super' },
    });
    expect(superCreated.statusCode).toBe(201);
    const superRow = await prisma.aiConversation.findUniqueOrThrow({
      where: { id: superCreated.json().id as string },
    });
    expect(superRow.tenantId).toBe(tenant.id);
    expect(superRow.userId).toBe(superAdmin.id);
    const superList = await app.inject({
      method: 'GET',
      url: '/consultant/conversations',
      headers: { cookie: superCookie },
    });
    expect(superList.json().data.map((item: { id: string }) => item.id)).not.toContain(memberId);
    expect(superList.json().data.map((item: { id: string }) => item.id)).not.toContain(conversationId);
  });
});
