import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app/build-app.js';
import { getPrismaClient, disconnectPrisma } from '../src/infrastructure/database/prisma.js';
import {
  createArgon2idPasswordHasher,
  createTenantRepository,
  createUserCredentialRepository,
  createUserRepository,
} from '../src/modules/auth/index.js';
import { Prisma } from '../src/generated/prisma/client.js';
import {
  AI_PROVIDER_MODEL_CATALOG,
  createAdvisorKnowledgeRepository,
  createAdvisorSettingsRepository,
  createBuildAdvisorContext,
} from '../src/modules/advisor/index.js';
import { buildSessionKeyPrefix } from '../src/modules/auth/session/redis-session-store.js';
import { buildMultipartPayload } from './helpers/image-fixtures.js';
import { cleanTestDatabase } from './helpers/test-database.js';

const KNOWLEDGE_DOC_FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'knowledge-documents',
);

const TEST_AUTH_SECRET = 'test-auth-secret-foundation-1-1a-32chars';
const TEST_REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const VALID_PASSWORD = 'Password#12345';
const NON_EXISTENT_TENANT_ID = '00000000-0000-4000-8000-000000000099';
const OPENAI_MODEL = AI_PROVIDER_MODEL_CATALOG.OPENAI.models[0];
const ANTHROPIC_MODEL = AI_PROVIDER_MODEL_CATALOG.ANTHROPIC.models[0];

const SETTINGS_PUBLIC_KEYS = [
  'configured',
  'status',
  'disabledReason',
  'companyName',
  'consultantEnabled',
  'proactiveEnabled',
  'proactiveEffective',
  'hasTenantComplements',
  'settingsVersion',
  'provider',
  'model',
  'consultantName',
  'businessSegment',
  'businessDescription',
  'adminPrompt',
  'tonePreset',
  'tone',
  'emojiPreference',
  'globalEnabled',
  'updatedAt',
] as const;

const GLOBAL_PUBLIC_KEYS = [
  'version',
  'enabled',
  'provider',
  'model',
  'consultantName',
  'tonePreset',
  'tone',
  'emojiPreference',
  'guidelines',
  'updatedAt',
] as const;

const APPROVED_GLOBAL = {
  enabled: true,
  provider: 'OPENAI',
  model: 'gpt-5.4-mini',
  consultantName: 'Alfred',
  tonePreset: 'CONSULTIVO',
  tone: null,
  emojiPreference: 'MODERATE',
  guidelines: null,
} as const;

const apps = new Set<Awaited<ReturnType<typeof buildApp>>>();
const prisma = getPrismaClient();
const tenants = createTenantRepository(prisma);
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

async function createPlatformUser(options: {
  email: string;
  role: 'ADMIN' | 'SUPER_ADMIN' | 'USER';
  tenantId?: string | null;
}) {
  let tenantId: string | null = null;

  if (options.role === 'USER') {
    if (options.tenantId != null) {
      tenantId = options.tenantId;
    } else {
      const tenant = await tenants.create({
        name: `tenant-${options.email}`,
        displayName: `Tenant ${options.email}`,
      });
      tenantId = tenant.id;
    }
  }

  const user = await users.create({
    name: options.email,
    email: options.email,
    role: options.role,
    tenantId: options.tenantId ?? tenantId,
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

async function buildTestApp() {
  const app = await buildApp();
  apps.add(app);
  return app;
}

function expectNoSecretLeak(payload: unknown) {
  const serialized = JSON.stringify(payload);
  const withoutHints = serialized.replace(/"displayHint":"sk-(?:proj-|ant-)?•+"/g, '"displayHint":"SAFE_HINT"');
  expect(withoutHints).not.toMatch(/api[_]?key/i);
  expect(withoutHints).not.toMatch(/sk-/i);
  expect(withoutHints).not.toMatch(/ai_runs/i);
  expect(withoutHints).not.toMatch(/encryptedSecret|encrypted_secret/);
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    expect(payload).not.toHaveProperty('apiKey');
    expect(payload).not.toHaveProperty('credential');
    expect(payload).not.toHaveProperty('encryptedSecret');
    expect(payload).not.toHaveProperty('tenantId');
    expect(payload).not.toHaveProperty('createdById');
    expect(payload).not.toHaveProperty('createdBy');
  }
}

describe('API administrativa /admin/consultant (F13.4)', () => {
  describe('auth / role', () => {
    it('rejeita sem sessão', async () => {
      const tenant = await tenants.create({
        name: 'consultant-unauth',
        displayName: 'Consultant Unauth',
      });
      const app = await buildTestApp();

      const options = await app.inject({ method: 'GET', url: '/admin/consultant/options' });
      expect(options.statusCode).toBe(401);
      expect(options.json().error.code).toBe('UNAUTHENTICATED');

      const settings = await app.inject({
        method: 'GET',
        url: `/admin/tenants/${tenant.id}/consultant`,
      });
      expect(settings.statusCode).toBe(401);
    });

    it('rejeita USER', async () => {
      await createPlatformUser({ email: 'user-consultant@api.test', role: 'USER' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'user-consultant@api.test');

      const response = await app.inject({
        method: 'GET',
        url: '/admin/consultant/options',
        headers: { cookie },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('FORBIDDEN');
    });

    it('rejeita ADMIN em Support Mode', async () => {
      const tenant = await tenants.create({
        name: 'consultant-support',
        displayName: 'Consultant Support',
      });
      await createPlatformUser({ email: 'admin-support-consultant@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-support-consultant@api.test');
      const enter = await app.inject({
        method: 'POST',
        url: '/auth/support/enter',
        headers: { cookie, 'user-agent': 'admin-consultant-support' },
        payload: { tenantId: tenant.id },
      });
      expect(enter.statusCode).toBe(200);

      const response = await app.inject({
        method: 'GET',
        url: `/admin/tenants/${tenant.id}/consultant`,
        headers: { cookie },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('FORBIDDEN');
    });
  });

  describe('GET /admin/consultant/options', () => {
    it('lista providers e models a partir do catálogo', async () => {
      await createPlatformUser({ email: 'admin-options@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-options@api.test');

      const response = await app.inject({
        method: 'GET',
        url: '/admin/consultant/options',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expectNoSecretLeak(body);
      expect(body.emojiPreferences).toEqual([
        { id: 'NONE', label: 'Não usar emojis' },
        { id: 'MODERATE', label: 'Usar com moderação' },
        { id: 'FREE', label: 'Usar livremente' },
      ]);
      expect(body.providers).toEqual(
        (Object.keys(AI_PROVIDER_MODEL_CATALOG) as Array<keyof typeof AI_PROVIDER_MODEL_CATALOG>).map(
          (id) => ({
            id,
            label: id === 'OPENAI' ? 'OpenAI' : 'Anthropic',
            models: AI_PROVIDER_MODEL_CATALOG[id].models.map((modelId) => ({
              id: modelId,
              label: modelId,
            })),
          }),
        ),
      );
    });
  });

  describe('GET/PUT /admin/tenants/:tenantId/consultant', () => {
    it('empresa sem ai_tenant_settings herda o global: ACTIVE, Alfred e nome oficial, sem criar linha', async () => {
      const tenant = await tenants.create({
        name: 'consultant-empty',
        displayName: 'Consultant Empty',
      });
      await createPlatformUser({ email: 'admin-empty@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-empty@api.test');

      const response = await app.inject({
        method: 'GET',
        url: `/admin/tenants/${tenant.id}/consultant`,
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(Object.keys(body).sort()).toEqual([...SETTINGS_PUBLIC_KEYS].sort());
      expect(body).toEqual({
        configured: true,
        status: 'ACTIVE',
        disabledReason: null,
        companyName: 'Consultant Empty',
        consultantEnabled: true,
        proactiveEnabled: false,
        proactiveEffective: false,
        hasTenantComplements: false,
        settingsVersion: null,
        provider: 'OPENAI',
        model: 'gpt-5.4-mini',
        consultantName: 'Alfred',
        businessSegment: null,
        businessDescription: null,
        adminPrompt: null,
        tonePreset: 'CONSULTIVO',
        tone: null,
        emojiPreference: 'MODERATE',
        globalEnabled: true,
        updatedAt: null,
      });
      expectNoSecretLeak(body);
      expect(await prisma.aiTenantSettings.count({ where: { tenantId: tenant.id } })).toBe(0);
    });

    it('salva complementos e interruptores sem tocar provider/model/nome/tom globais', async () => {
      const tenant = await tenants.create({
        name: 'consultant-upsert',
        displayName: 'Consultant Upsert',
      });
      await createPlatformUser({ email: 'admin-upsert@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-upsert@api.test');

      const saved = await app.inject({
        method: 'PUT',
        url: `/admin/tenants/${tenant.id}/consultant`,
        headers: { cookie },
        payload: {
          businessSegment: 'Clínica',
          businessDescription: 'Atendimento',
          adminPrompt: 'Seja objetivo',
        },
      });
      expect(saved.statusCode).toBe(200);
      expect(saved.json()).toMatchObject({
        status: 'ACTIVE',
        consultantEnabled: true,
        proactiveEnabled: false,
        hasTenantComplements: true,
        provider: 'OPENAI',
        model: 'gpt-5.4-mini',
        consultantName: 'Alfred',
        businessSegment: 'Clínica',
        businessDescription: 'Atendimento',
        adminPrompt: 'Seja objetivo',
      });
      expectNoSecretLeak(saved.json());

      const disabled = await app.inject({
        method: 'PUT',
        url: `/admin/tenants/${tenant.id}/consultant`,
        headers: { cookie },
        payload: { consultantEnabled: false },
      });
      expect(disabled.statusCode).toBe(200);
      expect(disabled.json()).toMatchObject({
        status: 'DISABLED',
        disabledReason: 'TENANT',
        consultantEnabled: false,
        businessSegment: 'Clínica',
        adminPrompt: 'Seja objetivo',
      });

      const raw = await prisma.aiTenantSettings.findUniqueOrThrow({ where: { tenantId: tenant.id } });
      // Colunas legadas recebem sombra do global (rollback) e status acompanha o interruptor.
      expect(raw).toMatchObject({
        provider: 'OPENAI',
        model: 'gpt-5.4-mini',
        consultantName: 'Alfred',
        status: 'DISABLED',
        consultantEnabled: false,
        proactiveEnabled: false,
      });

      const legacyAlias = await app.inject({
        method: 'PUT',
        url: `/admin/tenants/${tenant.id}/consultant`,
        headers: { cookie },
        payload: { status: 'ACTIVE' },
      });
      expect(legacyAlias.statusCode).toBe(200);
      expect(legacyAlias.json()).toMatchObject({ status: 'ACTIVE', consultantEnabled: true });
      expect(await prisma.aiTenantSettings.count({ where: { tenantId: tenant.id } })).toBe(1);

      const audits = await prisma.auditLog.findMany({
        where: { action: 'consultant.settings_updated', tenantId: tenant.id },
        orderBy: { createdAt: 'asc' },
      });
      expect(audits).toHaveLength(3);
      expect(audits[1]?.metadata).toMatchObject({
        consultantEnabledBefore: true,
        consultantEnabledAfter: false,
      });
    });

    it('recusa campos globais (managed_globally) sem sobrescrever o global em silêncio', async () => {
      const tenant = await tenants.create({
        name: 'consultant-invalid-model',
        displayName: 'Consultant Invalid',
      });
      await createPlatformUser({ email: 'admin-invalid-model@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-invalid-model@api.test');

      const legacyClient = await app.inject({
        method: 'PUT',
        url: `/admin/tenants/${tenant.id}/consultant`,
        headers: { cookie },
        payload: {
          status: 'ACTIVE',
          provider: 'ANTHROPIC',
          model: ANTHROPIC_MODEL,
          consultantName: 'Outro',
          tonePreset: 'AMIGAVEL',
          emojiPreference: 'FREE',
        },
      });
      expect(legacyClient.statusCode).toBe(422);
      const fields = legacyClient
        .json()
        .error.details.filter((d: { issue: string }) => d.issue === 'managed_globally')
        .map((d: { field: string }) => d.field)
        .sort();
      expect(fields).toEqual(['consultantName', 'emojiPreference', 'model', 'provider', 'tonePreset']);
      expect(await prisma.aiTenantSettings.count({ where: { tenantId: tenant.id } })).toBe(0);
      expect(await prisma.aiPlatformConsultantSettings.count()).toBe(0);

      const invalidToggle = await app.inject({
        method: 'PUT',
        url: `/admin/tenants/${tenant.id}/consultant`,
        headers: { cookie },
        payload: { proactiveEnabled: 'sim' },
      });
      expect(invalidToggle.statusCode).toBe(422);
    });

    it('rejeita body com tenantId e nunca aceita/retorna apiKey', async () => {
      const tenant = await tenants.create({
        name: 'consultant-secrets',
        displayName: 'Consultant Secrets',
      });
      await createPlatformUser({ email: 'admin-secrets@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-secrets@api.test');

      const withTenantId = await app.inject({
        method: 'PUT',
        url: `/admin/tenants/${tenant.id}/consultant`,
        headers: { cookie },
        payload: { consultantEnabled: true, tenantId: tenant.id },
      });
      expect(withTenantId.statusCode).toBe(422);
      expect(withTenantId.json().error.details?.some((d: { field: string }) => d.field === 'tenantId')).toBe(
        true,
      );

      const withApiKey = await app.inject({
        method: 'PUT',
        url: `/admin/tenants/${tenant.id}/consultant`,
        headers: { cookie },
        payload: { consultantEnabled: true, apiKey: 'sk-should-never-persist' },
      });
      expect(withApiKey.statusCode).toBe(422);
      expect(withApiKey.json().error.details?.some((d: { field: string }) => d.field === 'apiKey')).toBe(
        true,
      );

      const created = await app.inject({
        method: 'PUT',
        url: `/admin/tenants/${tenant.id}/consultant`,
        headers: { cookie },
        payload: { consultantEnabled: true },
      });
      expect(created.statusCode).toBe(200);
      expectNoSecretLeak(created.json());
      expect(Object.keys(created.json()).sort()).toEqual([...SETTINGS_PUBLIC_KEYS].sort());

      const raw = await prisma.aiTenantSettings.findUnique({ where: { tenantId: tenant.id } });
      expect(JSON.stringify(raw)).not.toMatch(/sk-|api[_]?key/i);
    });

    it('retorna 404 para tenant inexistente no GET e no PUT', async () => {
      await createPlatformUser({ email: 'admin-missing@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-missing@api.test');

      const put = await app.inject({
        method: 'PUT',
        url: `/admin/tenants/${NON_EXISTENT_TENANT_ID}/consultant`,
        headers: { cookie },
        payload: { consultantEnabled: true },
      });
      expect(put.statusCode).toBe(404);
      expect(put.json().error.code).toBe('NOT_FOUND');

      const get = await app.inject({
        method: 'GET',
        url: `/admin/tenants/${NON_EXISTENT_TENANT_ID}/consultant`,
        headers: { cookie },
      });
      expect(get.statusCode).toBe(404);
    });
  });

  describe('configuração global /admin/consultant/settings', () => {
    it('sem linha persistida devolve os defaults aprovados (version null)', async () => {
      await createPlatformUser({ email: 'admin-global-get@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-global-get@api.test');

      const response = await app.inject({
        method: 'GET',
        url: '/admin/consultant/settings',
        headers: { cookie },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(Object.keys(body).sort()).toEqual([...GLOBAL_PUBLIC_KEYS].sort());
      expect(body).toEqual({ ...APPROVED_GLOBAL, version: null, updatedAt: null });
      expectNoSecretLeak(body);
    });

    it('alteração global versiona, aplica a todas as empresas e restauração cria nova versão', async () => {
      const tenantA = await tenants.create({ name: 'global-a', displayName: 'Empresa A' });
      const tenantB = await tenants.create({ name: 'global-b', displayName: 'Empresa B' });
      const admin = await createPlatformUser({ email: 'admin-global@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-global@api.test');

      const v1 = await app.inject({
        method: 'PUT',
        url: '/admin/consultant/settings',
        headers: { cookie },
        payload: { ...APPROVED_GLOBAL },
      });
      expect(v1.statusCode).toBe(200);
      expect(v1.json()).toMatchObject({ version: 1, consultantName: 'Alfred' });

      const v2 = await app.inject({
        method: 'PUT',
        url: '/admin/consultant/settings',
        headers: { cookie },
        payload: {
          ...APPROVED_GLOBAL,
          model: OPENAI_MODEL,
          consultantName: 'Bruna',
          tonePreset: 'PERSONALIZADO',
          tone: 'Tom próprio da plataforma',
          emojiPreference: 'NONE',
          guidelines: 'Diretriz global de teste',
        },
      });
      expect(v2.statusCode).toBe(200);
      expect(v2.json()).toMatchObject({
        version: 2,
        model: OPENAI_MODEL,
        consultantName: 'Bruna',
        tonePreset: 'PERSONALIZADO',
        tone: 'Tom próprio da plataforma',
        guidelines: 'Diretriz global de teste',
      });

      for (const tenant of [tenantA, tenantB]) {
        const effective = await app.inject({
          method: 'GET',
          url: `/admin/tenants/${tenant.id}/consultant`,
          headers: { cookie },
        });
        expect(effective.json()).toMatchObject({
          consultantName: 'Bruna',
          model: OPENAI_MODEL,
          tonePreset: 'PERSONALIZADO',
          emojiPreference: 'NONE',
          settingsVersion: 2,
          companyName: tenant.displayName,
        });
      }

      const versions = await app.inject({
        method: 'GET',
        url: '/admin/consultant/settings/versions?limit=10',
        headers: { cookie },
      });
      expect(versions.statusCode).toBe(200);
      expect(versions.json().data.map((v: { version: number }) => v.version)).toEqual([2, 1]);
      expect(versions.json().data[0]).toMatchObject({ createdByName: admin.name, restoredFromVersion: null });
      expect(versions.json().pagination).toMatchObject({ total: 2, hasMore: false });

      const restored = await app.inject({
        method: 'POST',
        url: '/admin/consultant/settings/versions/1/restore',
        headers: { cookie },
      });
      expect(restored.statusCode).toBe(200);
      expect(restored.json()).toMatchObject({ version: 3, consultantName: 'Alfred', guidelines: null });
      expect(await prisma.aiPlatformConsultantSettingsVersion.count()).toBe(3);
      const v3 = await prisma.aiPlatformConsultantSettingsVersion.findUniqueOrThrow({ where: { version: 3 } });
      expect(v3).toMatchObject({ restoredFromVersion: 1, createdById: admin.id });

      const audit = await prisma.auditLog.findMany({
        where: { action: { in: ['consultant.global_settings_updated', 'consultant.global_settings_restored'] } },
        orderBy: { createdAt: 'asc' },
      });
      expect(audit.map((row) => row.action)).toEqual([
        'consultant.global_settings_updated',
        'consultant.global_settings_updated',
        'consultant.global_settings_restored',
      ]);
      expect(audit[1]?.metadata).toMatchObject({
        fromVersion: 1,
        toVersion: 2,
        before: { consultantName: 'Alfred', tonePreset: 'CONSULTIVO' },
        after: { consultantName: 'Bruna', tonePreset: 'PERSONALIZADO' },
      });
      expect(JSON.stringify(audit[1]?.metadata)).not.toContain('Diretriz global de teste');

      const missing = await app.inject({
        method: 'POST',
        url: '/admin/consultant/settings/versions/99/restore',
        headers: { cookie },
      });
      expect(missing.statusCode).toBe(404);
    });

    it('desligamento global prevalece sobre o interruptor da empresa', async () => {
      const tenant = await tenants.create({ name: 'global-off', displayName: 'Empresa Off' });
      await createPlatformUser({ email: 'admin-global-off@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-global-off@api.test');

      await app.inject({
        method: 'PUT',
        url: `/admin/tenants/${tenant.id}/consultant`,
        headers: { cookie },
        payload: { consultantEnabled: true, proactiveEnabled: true },
      });
      const off = await app.inject({
        method: 'PUT',
        url: '/admin/consultant/settings',
        headers: { cookie },
        payload: { ...APPROVED_GLOBAL, enabled: false },
      });
      expect(off.statusCode).toBe(200);

      const effective = await app.inject({
        method: 'GET',
        url: `/admin/tenants/${tenant.id}/consultant`,
        headers: { cookie },
      });
      expect(effective.json()).toMatchObject({
        status: 'DISABLED',
        disabledReason: 'GLOBAL',
        consultantEnabled: true,
        // Escolha da empresa preservada na tela; efetivo desligado pelo global.
        proactiveEnabled: true,
        proactiveEffective: false,
        globalEnabled: false,
      });
    });

    it('valida provider/model/nome/tom e exige tom personalizado quando PERSONALIZADO', async () => {
      await createPlatformUser({ email: 'admin-global-invalid@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-global-invalid@api.test');

      const cases = [
        [{ ...APPROVED_GLOBAL, model: 'modelo-nao-permitido' }, 'model'],
        [{ ...APPROVED_GLOBAL, provider: 'GEMINI' }, 'provider'],
        [{ ...APPROVED_GLOBAL, consultantName: '<script>' }, 'consultantName'],
        [{ ...APPROVED_GLOBAL, tonePreset: 'PERSONALIZADO', tone: '  ' }, 'tone'],
        [{ ...APPROVED_GLOBAL, guidelines: 'x'.repeat(4_001) }, 'guidelines'],
        [{ ...APPROVED_GLOBAL, tenantId: NON_EXISTENT_TENANT_ID }, 'tenantId'],
      ] as const;
      for (const [payload, field] of cases) {
        const response = await app.inject({
          method: 'PUT',
          url: '/admin/consultant/settings',
          headers: { cookie },
          payload,
        });
        expect(response.statusCode, field).toBe(422);
        expect(
          response.json().error.details.some((d: { field: string }) => d.field === field),
          field,
        ).toBe(true);
      }
      expect(await prisma.aiPlatformConsultantSettings.count()).toBe(0);
    });

    it('SUPER_ADMIN também administra; USER e Support Mode recebem 403', async () => {
      const tenant = await tenants.create({ name: 'global-roles', displayName: 'Global Roles' });
      await createPlatformUser({ email: 'super-global@api.test', role: 'SUPER_ADMIN' });
      await createPlatformUser({ email: 'user-global@api.test', role: 'USER', tenantId: tenant.id });
      await createPlatformUser({ email: 'admin-support-global@api.test', role: 'ADMIN' });
      const app = await buildTestApp();

      const superCookie = await loginAs(app, 'super-global@api.test');
      const superPut = await app.inject({
        method: 'PUT',
        url: '/admin/consultant/settings',
        headers: { cookie: superCookie },
        payload: { ...APPROVED_GLOBAL },
      });
      expect(superPut.statusCode).toBe(200);

      const userCookie = await loginAs(app, 'user-global@api.test');
      for (const request of [
        { method: 'GET' as const, url: '/admin/consultant/settings' },
        { method: 'PUT' as const, url: '/admin/consultant/settings', payload: { ...APPROVED_GLOBAL } },
        { method: 'GET' as const, url: '/admin/consultant/settings/versions' },
        { method: 'POST' as const, url: '/admin/consultant/settings/versions/1/restore' },
      ]) {
        const response = await app.inject({ ...request, headers: { cookie: userCookie } });
        expect(response.statusCode, `${request.method} ${request.url}`).toBe(403);
      }

      const supportCookie = await loginAs(app, 'admin-support-global@api.test');
      const enter = await app.inject({
        method: 'POST',
        url: '/auth/support/enter',
        headers: { cookie: supportCookie, 'user-agent': 'admin-consultant-global-support' },
        payload: { tenantId: tenant.id },
      });
      expect(enter.statusCode).toBe(200);
      const supportPut = await app.inject({
        method: 'PUT',
        url: '/admin/consultant/settings',
        headers: { cookie: supportCookie },
        payload: { ...APPROVED_GLOBAL, consultantName: 'Suporte' },
      });
      expect(supportPut.statusCode).toBe(403);
      const tenantPut = await app.inject({
        method: 'PUT',
        url: `/admin/tenants/${tenant.id}/consultant`,
        headers: { cookie: supportCookie },
        payload: { consultantEnabled: false },
      });
      expect(tenantPut.statusCode).toBe(403);
      expect(await prisma.aiPlatformConsultantSettingsVersion.count()).toBe(1);
    });
  });

  describe('knowledge CRUD', () => {
    it('cria, lista, atualiza e remove conhecimento', async () => {
      const tenant = await tenants.create({
        name: 'consultant-knowledge',
        displayName: 'Consultant Knowledge',
      });
      await createPlatformUser({ email: 'admin-knowledge@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-knowledge@api.test');

      const created = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge`,
        headers: { cookie },
        payload: {
          title: 'Protocolo clínico',
          content: 'Atender com prioridade os casos urgentes.',
          status: 'ACTIVE',
        },
      });
      expect(created.statusCode).toBe(201);
      const createdBody = created.json();
      expect(createdBody).toMatchObject({
        title: 'Protocolo clínico',
        content: 'Atender com prioridade os casos urgentes.',
        contentType: 'TEXT',
        status: 'ACTIVE',
      });
      expect(createdBody.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      expectNoSecretLeak(createdBody);

      const listed = await app.inject({
        method: 'GET',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge`,
        headers: { cookie },
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().data).toHaveLength(1);
      expect(listed.json().data[0].id).toBe(createdBody.id);
      expectNoSecretLeak(listed.json());

      const patched = await app.inject({
        method: 'PATCH',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge/${createdBody.id}`,
        headers: { cookie },
        payload: {
          title: 'Protocolo atualizado',
          status: 'DISABLED',
        },
      });
      expect(patched.statusCode).toBe(200);
      expect(patched.json()).toMatchObject({
        id: createdBody.id,
        title: 'Protocolo atualizado',
        content: 'Atender com prioridade os casos urgentes.',
        status: 'DISABLED',
        contentType: 'TEXT',
      });
      expectNoSecretLeak(patched.json());

      const removed = await app.inject({
        method: 'DELETE',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge/${createdBody.id}`,
        headers: { cookie },
      });
      expect(removed.statusCode).toBe(204);

      const afterDelete = await app.inject({
        method: 'GET',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge`,
        headers: { cookie },
      });
      expect(afterDelete.json().data).toHaveLength(0);
    });

    it('aceita o cadastro textual homologado sem contentType no payload', async () => {
      const tenant = await tenants.create({
        name: 'consultant-knowledge-life',
        displayName: 'Clínica Life',
      });
      const other = await tenants.create({
        name: 'consultant-knowledge-other',
        displayName: 'Outra Empresa',
      });
      await createPlatformUser({ email: 'admin-knowledge-life@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-knowledge-life@api.test');
      const title = 'Meta interna de faturamento';
      const content =
        'A meta interna de faturamento mensal da Clínica Life é de R$ 250.000,00.';

      const created = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge`,
        headers: { cookie },
        payload: { title, content },
      });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({
        title,
        content,
        contentType: 'TEXT',
        status: 'ACTIVE',
      });
      expectNoSecretLeak(created.json());

      const withType = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge`,
        headers: { cookie },
        payload: { title: 'Observação operacional', content: 'Atendimento até 18h.', contentType: 'TEXT' },
      });
      expect(withType.statusCode).toBe(201);

      const rejectedType = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge`,
        headers: { cookie },
        payload: { title, content, contentType: 'PDF' },
      });
      expect(rejectedType.statusCode).toBe(422);

      const otherKnowledge = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${other.id}/consultant/knowledge`,
        headers: { cookie },
        payload: { title: 'Segredo de outro tenant', content: 'CROSS_TENANT_KNOWLEDGE' },
      });
      expect(otherKnowledge.statusCode).toBe(201);

      const disabled = await app.inject({
        method: 'PATCH',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge/${withType.json().id}`,
        headers: { cookie },
        payload: { status: 'DISABLED' },
      });
      expect(disabled.statusCode).toBe(200);
      expect(disabled.json().status).toBe('DISABLED');

      const settings = createAdvisorSettingsRepository(prisma);
      await settings.upsertSettings(tenant.id, { provider: 'OPENAI', status: 'ACTIVE' });
      const knowledge = createAdvisorKnowledgeRepository(prisma);
      const context = await createBuildAdvisorContext({
        settings,
        knowledge,
        conversations: {
          findConversation: async () => null,
          listMessages: async () => [],
        },
        cashFlow: {
          getMonthlyCashFlow: async ({ tenantId }) => ({
            tenantId,
            today: new Date('2026-09-24T00:00:00.000Z'),
            monthKey: '2026-09',
            from: new Date('2026-09-01T00:00:00.000Z'),
            to: new Date('2026-09-30T00:00:00.000Z'),
            costCenterCashSplit: true,
            realized: {
              inflows: new Prisma.Decimal('0'),
              outflows: new Prisma.Decimal('0'),
              result: new Prisma.Decimal('0'),
            },
            realizedByCategory: { inflows: null, outflows: null },
            expected: {
              receivables: new Prisma.Decimal('0'),
              payables: new Prisma.Decimal('0'),
              result: new Prisma.Decimal('0'),
            },
            overdue: {
              receivables: new Prisma.Decimal('0'),
              payables: new Prisma.Decimal('0'),
              ofMonth: { receivables: new Prisma.Decimal('0'), payables: new Prisma.Decimal('0') },
            },
            stock: {
              receivables: { open: null, overdue: null, dueToday: null, upcoming: null },
              payables: { open: null, overdue: null, dueToday: null, upcoming: null },
            },
            coverage: null,
            daily: { realized: [], expected: [] },
          }),
        },
        analytics: {
          getFinancialStockSnapshot: async ({ tenantId }) => ({
            tenantId,
            today: new Date('2026-09-24T00:00:00.000Z'),
            receivables: {
              open: new Prisma.Decimal('0'),
              overdue: new Prisma.Decimal('0'),
              upcoming: new Prisma.Decimal('0'),
            },
            payables: {
              open: new Prisma.Decimal('0'),
              overdue: new Prisma.Decimal('0'),
              upcoming: new Prisma.Decimal('0'),
            },
            receivableDelinquency: {
              overdueUnpaid: new Prisma.Decimal('0'),
              openUnpaid: new Prisma.Decimal('0'),
              rate: new Prisma.Decimal('0'),
            },
          }),
        },
      }).build({
        tenantId: tenant.id,
        question: 'Qual é a meta interna de faturamento?',
        // Texto legado (~22k) satura o orçamento de 24k e esvazia TENANT_KNOWLEDGE; o modo
        // agente envia as próprias instruções (ADR-052, "Orçamento de contexto").
        platformInstructions: () => 'PLATFORM_TEST_INSTRUCTIONS',
      });

      const knowledgeBlock = context.blocks.find((block) => block.type === 'TENANT_KNOWLEDGE');
      expect(knowledgeBlock?.trustLevel).toBe('UNTRUSTED');
      expect(knowledgeBlock?.content).toContain(title);
      expect(knowledgeBlock?.content).toContain(content);
      expect(knowledgeBlock?.content).not.toContain('CROSS_TENANT_KNOWLEDGE');
      expect(knowledgeBlock?.content).not.toContain('Atendimento até 18h.');
      expect(context.blocks.find((block) => block.type === 'PLATFORM_INSTRUCTIONS')?.content).toBeTruthy();
    });

    it('USER e Support Mode não cadastram conhecimento', async () => {
      const tenant = await tenants.create({
        name: 'consultant-knowledge-auth',
        displayName: 'Consultant Auth',
      });
      await createPlatformUser({ email: 'user-knowledge@api.test', role: 'USER', tenantId: tenant.id });
      await createPlatformUser({ email: 'admin-knowledge-auth@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const userCookie = await loginAs(app, 'user-knowledge@api.test');
      const adminCookie = await loginAs(app, 'admin-knowledge-auth@api.test');

      const forbidden = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge`,
        headers: { cookie: userCookie },
        payload: {
          title: 'Meta interna de faturamento',
          content: 'A meta interna de faturamento mensal da Clínica Life é de R$ 250.000,00.',
        },
      });
      expect(forbidden.statusCode).toBe(403);

      const enter = await app.inject({
        method: 'POST',
        url: '/auth/support/enter',
        headers: { cookie: adminCookie, 'user-agent': 'admin-knowledge-auth' },
        payload: { tenantId: tenant.id },
      });
      expect(enter.statusCode).toBe(200);
      const support = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge`,
        headers: { cookie: adminCookie },
        payload: {
          title: 'Meta interna de faturamento',
          content: 'A meta interna de faturamento mensal da Clínica Life é de R$ 250.000,00.',
        },
      });
      expect(support.statusCode).toBe(403);
      expect(await prisma.aiKnowledgeEntry.count()).toBe(0);
    });

    it('retorna 404 ao acessar conhecimento de outro tenant', async () => {
      const tenantA = await tenants.create({
        name: 'consultant-know-a',
        displayName: 'Consultant A',
      });
      const tenantB = await tenants.create({
        name: 'consultant-know-b',
        displayName: 'Consultant B',
      });
      await createPlatformUser({ email: 'admin-cross@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-cross@api.test');

      const createdB = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${tenantB.id}/consultant/knowledge`,
        headers: { cookie },
        payload: {
          title: 'Segredo B',
          content: 'Conhecimento exclusivo de B',
        },
      });
      expect(createdB.statusCode).toBe(201);
      const entryId = createdB.json().id as string;

      const listedA = await app.inject({
        method: 'GET',
        url: `/admin/tenants/${tenantA.id}/consultant/knowledge`,
        headers: { cookie },
      });
      expect(listedA.json().data).toEqual([]);

      const patched = await app.inject({
        method: 'PATCH',
        url: `/admin/tenants/${tenantA.id}/consultant/knowledge/${entryId}`,
        headers: { cookie },
        payload: { title: 'Tentativa cruzada' },
      });
      expect(patched.statusCode).toBe(404);
      expect(patched.json().error.code).toBe('NOT_FOUND');
      expect(JSON.stringify(patched.json())).not.toContain('Segredo B');

      const removed = await app.inject({
        method: 'DELETE',
        url: `/admin/tenants/${tenantA.id}/consultant/knowledge/${entryId}`,
        headers: { cookie },
      });
      expect(removed.statusCode).toBe(404);

      const stillOnB = await app.inject({
        method: 'GET',
        url: `/admin/tenants/${tenantB.id}/consultant/knowledge`,
        headers: { cookie },
      });
      expect(stillOnB.json().data).toHaveLength(1);
      expect(stillOnB.json().data[0].id).toBe(entryId);
    });

    it('rejeita UUID inválido e entry inexistente', async () => {
      const tenant = await tenants.create({
        name: 'consultant-know-404',
        displayName: 'Consultant 404',
      });
      await createPlatformUser({ email: 'admin-know-404@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-know-404@api.test');

      const invalid = await app.inject({
        method: 'DELETE',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge/not-a-uuid`,
        headers: { cookie },
      });
      expect(invalid.statusCode).toBe(422);

      const missing = await app.inject({
        method: 'DELETE',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge/${randomUUID()}`,
        headers: { cookie },
      });
      expect(missing.statusCode).toBe(404);
    });
  });

  describe('GET/PUT/DELETE /admin/consultant/providers', () => {
    const previousOpenAi = process.env.OPENAI_API_KEY;
    const previousAnthropic = process.env.ANTHROPIC_API_KEY;

    afterEach(() => {
      if (previousOpenAi === undefined) {
        delete process.env.OPENAI_API_KEY;
      } else {
        process.env.OPENAI_API_KEY = previousOpenAi;
      }
      if (previousAnthropic === undefined) {
        delete process.env.ANTHROPIC_API_KEY;
      } else {
        process.env.ANTHROPIC_API_KEY = previousAnthropic;
      }
    });

    function useProviderEnv(openai: string | null, anthropic: string | null) {
      if (openai === null) {
        delete process.env.OPENAI_API_KEY;
      } else {
        process.env.OPENAI_API_KEY = openai;
      }
      if (anthropic === null) {
        delete process.env.ANTHROPIC_API_KEY;
      } else {
        process.env.ANTHROPIC_API_KEY = anthropic;
      }
    }

    function openaiStatus(data: unknown) {
      expect(Array.isArray(data)).toBe(true);
      return (data as Array<Record<string, unknown>>).find((item) => item.provider === 'OPENAI');
    }

    it('NONE quando não há MANAGED nem ENV', async () => {
      useProviderEnv(null, null);
      await createPlatformUser({ email: 'admin-providers-none@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-providers-none@api.test');

      const listed = await app.inject({
        method: 'GET',
        url: '/admin/consultant/providers',
        headers: { cookie },
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().data).toEqual([
        {
          provider: 'OPENAI',
          configured: false,
          source: 'NONE',
          displayHint: null,
          configuredAt: null,
        },
        {
          provider: 'ANTHROPIC',
          configured: false,
          source: 'NONE',
          displayHint: null,
          configuredAt: null,
        },
      ]);
      expectNoSecretLeak(listed.json());
    });

    it('ENV não devolve hint nem qualquer trecho da env', async () => {
      const envSecret = 'sk-env-openai-fixture-must-stay-server-side';
      useProviderEnv(envSecret, null);
      await createPlatformUser({ email: 'admin-providers-env@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-providers-env@api.test');

      const listed = await app.inject({
        method: 'GET',
        url: '/admin/consultant/providers',
        headers: { cookie },
      });
      expect(listed.statusCode).toBe(200);
      expect(openaiStatus(listed.json().data)).toEqual({
        provider: 'OPENAI',
        configured: true,
        source: 'ENV',
        displayHint: null,
        configuredAt: null,
      });
      expectNoSecretLeak(listed.json());
      expect(JSON.stringify(listed.json())).not.toContain(envSecret);
      expect(JSON.stringify(listed.json())).not.toContain('sk-env');
    });

    it('ADMIN cadastra MANAGED, MANAGED vence ENV e DELETE volta para ENV', async () => {
      const envSecret = 'sk-env-openai-still-present-after-delete';
      const managed = 'sk-proj-managed-openai-key-value';
      const replacement = 'sk-proj-replacement-openai-key-value';
      useProviderEnv(envSecret, null);
      await createPlatformUser({ email: 'admin-providers@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-providers@api.test');

      const put = await app.inject({
        method: 'PUT',
        url: '/admin/consultant/providers/OPENAI/credential',
        headers: { cookie },
        payload: { credential: managed },
      });
      expect(put.statusCode).toBe(200);
      expect(put.json()).toEqual({
        provider: 'OPENAI',
        configured: true,
        source: 'MANAGED',
        displayHint: 'sk-proj-••••••••',
        configuredAt: expect.any(String),
      });
      expectNoSecretLeak(put.json());
      expect(JSON.stringify(put.json())).not.toContain(managed);
      expect(JSON.stringify(put.json())).not.toContain(envSecret);

      const stored = await prisma.aiPlatformCredential.findUnique({ where: { provider: 'OPENAI' } });
      expect(stored?.encryptedSecret.startsWith('v1.')).toBe(true);
      expect(stored?.encryptedSecret).not.toContain(managed);
      expect(stored?.displayHint).toBe('sk-proj-••••••••');
      expect(stored?.displayHint).not.toContain('managed');

      const listed = await app.inject({
        method: 'GET',
        url: '/admin/consultant/providers',
        headers: { cookie },
      });
      expect(openaiStatus(listed.json().data)).toMatchObject({
        provider: 'OPENAI',
        configured: true,
        source: 'MANAGED',
        displayHint: 'sk-proj-••••••••',
      });
      expectNoSecretLeak(listed.json());

      const replaced = await app.inject({
        method: 'PUT',
        url: '/admin/consultant/providers/OPENAI/credential',
        headers: { cookie },
        payload: { credential: replacement },
      });
      expect(replaced.statusCode).toBe(200);
      expect(replaced.json().displayHint).toBe('sk-proj-••••••••');
      const storedAfter = await prisma.aiPlatformCredential.findUnique({
        where: { provider: 'OPENAI' },
      });
      expect(storedAfter?.encryptedSecret).not.toBe(stored?.encryptedSecret);
      expect(storedAfter?.encryptedSecret).not.toContain(replacement);
      expect(await prisma.aiPlatformCredential.count()).toBe(1);

      const removed = await app.inject({
        method: 'DELETE',
        url: '/admin/consultant/providers/OPENAI/credential',
        headers: { cookie },
      });
      expect(removed.statusCode).toBe(200);
      expect(removed.json()).toEqual({
        provider: 'OPENAI',
        configured: true,
        source: 'ENV',
        displayHint: null,
        configuredAt: null,
      });
      expect(await prisma.aiPlatformCredential.findUnique({ where: { provider: 'OPENAI' } })).toBeNull();
      expect(JSON.stringify(removed.json())).not.toContain(envSecret);
    });

    it('DELETE MANAGED sem ENV volta para NONE', async () => {
      useProviderEnv(null, null);
      await createPlatformUser({ email: 'admin-providers-none-del@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-providers-none-del@api.test');

      await app.inject({
        method: 'PUT',
        url: '/admin/consultant/providers/OPENAI/credential',
        headers: { cookie },
        payload: { credential: 'sk-proj-only-managed-key' },
      });

      const removed = await app.inject({
        method: 'DELETE',
        url: '/admin/consultant/providers/OPENAI/credential',
        headers: { cookie },
      });
      expect(removed.statusCode).toBe(200);
      expect(removed.json()).toEqual({
        provider: 'OPENAI',
        configured: false,
        source: 'NONE',
        displayHint: null,
        configuredAt: null,
      });
    });

    it('SUPER_ADMIN também gerencia e USER recebe 403', async () => {
      useProviderEnv(null, null);
      await createPlatformUser({ email: 'super-providers@api.test', role: 'SUPER_ADMIN' });
      await createPlatformUser({ email: 'user-providers@api.test', role: 'USER' });
      const app = await buildTestApp();
      const superCookie = await loginAs(app, 'super-providers@api.test');
      const userCookie = await loginAs(app, 'user-providers@api.test');

      const put = await app.inject({
        method: 'PUT',
        url: '/admin/consultant/providers/ANTHROPIC/credential',
        headers: { cookie: superCookie },
        payload: { credential: 'sk-ant-platform-test-key' },
      });
      expect(put.statusCode).toBe(200);
      expect(put.json()).toEqual({
        provider: 'ANTHROPIC',
        configured: true,
        source: 'MANAGED',
        displayHint: 'sk-ant-••••••••',
        configuredAt: expect.any(String),
      });

      const forbidden = await app.inject({
        method: 'GET',
        url: '/admin/consultant/providers',
        headers: { cookie: userCookie },
      });
      expect(forbidden.statusCode).toBe(403);
    });

    it('Support Mode não eleva gestão de credencial', async () => {
      useProviderEnv(null, null);
      const tenant = await tenants.create({
        name: 'providers-support',
        displayName: 'Providers Support',
      });
      await createPlatformUser({ email: 'admin-providers-support@api.test', role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, 'admin-providers-support@api.test');
      const enter = await app.inject({
        method: 'POST',
        url: '/auth/support/enter',
        headers: { cookie, 'user-agent': 'admin-providers-support' },
        payload: { tenantId: tenant.id },
      });
      expect(enter.statusCode).toBe(200);

      const response = await app.inject({
        method: 'PUT',
        url: '/admin/consultant/providers/OPENAI/credential',
        headers: { cookie },
        payload: { credential: 'sk-should-not-store' },
      });
      expect(response.statusCode).toBe(403);
      expect(await prisma.aiPlatformCredential.count()).toBe(0);
    });
  });

  describe('knowledge-documents CRUD (F13.8.2A)', () => {
    it('ADMIN faz upload MD até READY, lista, ativa e exclui sem storageKey', async () => {
      const suffix = randomUUID().slice(0, 8);
      const tenant = await tenants.create({
        name: `consultant-kd-md-${suffix}`,
        displayName: 'Consultant KD MD',
      });
      await createPlatformUser({ email: `admin-kd-md-${suffix}@api.test`, role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, `admin-kd-md-${suffix}@api.test`);
      const body = await readFile(path.join(KNOWLEDGE_DOC_FIXTURES, 'consultant-knowledge.sample.md'));
      const multipart = buildMultipartPayload({
        fieldName: 'file',
        filename: 'Base Consultor.md',
        mimeType: 'text/markdown',
        body,
      });

      const created = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge-documents`,
        headers: { cookie, 'content-type': multipart.contentType },
        payload: multipart.payload,
      });
      expect(created.statusCode).toBe(201);
      const doc = created.json();
      expect(doc.processingStatus).toBe('READY');
      expect(doc.chunkCount).toBeGreaterThan(5);
      expect(doc.status).toBe('DISABLED');
      expect(doc).not.toHaveProperty('storageKey');
      expect(JSON.stringify(doc)).not.toContain('/knowledge/');

      const listed = await app.inject({
        method: 'GET',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge-documents`,
        headers: { cookie },
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().data).toHaveLength(1);

      const activated = await app.inject({
        method: 'PATCH',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge-documents/${doc.id}`,
        headers: { cookie },
        payload: { status: 'ACTIVE' },
      });
      expect(activated.statusCode).toBe(200);
      expect(activated.json().status).toBe('ACTIVE');

      const removed = await app.inject({
        method: 'DELETE',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge-documents/${doc.id}`,
        headers: { cookie },
      });
      expect(removed.statusCode).toBe(204);
      expect(await prisma.aiKnowledgeDocument.count()).toBe(0);
      expect(await prisma.aiKnowledgeDocumentChunk.count()).toBe(0);
    });

    it('USER e Support Mode não fazem upload documental', async () => {
      const suffix = randomUUID().slice(0, 8);
      const tenant = await tenants.create({
        name: `consultant-kd-auth-${suffix}`,
        displayName: 'Consultant KD Auth',
      });
      await createPlatformUser({
        email: `user-kd-${suffix}@api.test`,
        role: 'USER',
        tenantId: tenant.id,
      });
      await createPlatformUser({ email: `admin-kd-auth-${suffix}@api.test`, role: 'ADMIN' });
      const app = await buildTestApp();
      const userCookie = await loginAs(app, `user-kd-${suffix}@api.test`);
      const adminCookie = await loginAs(app, `admin-kd-auth-${suffix}@api.test`);
      const multipart = buildMultipartPayload({
        fieldName: 'file',
        filename: 'guia.md',
        mimeType: 'text/markdown',
        body: Buffer.from('# guia\n\nconteúdo', 'utf8'),
      });

      const forbidden = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge-documents`,
        headers: { cookie: userCookie, 'content-type': multipart.contentType },
        payload: multipart.payload,
      });
      expect(forbidden.statusCode).toBe(403);

      const enter = await app.inject({
        method: 'POST',
        url: '/auth/support/enter',
        headers: { cookie: adminCookie, 'user-agent': 'admin-kd-auth' },
        payload: { tenantId: tenant.id },
      });
      expect(enter.statusCode).toBe(200);
      const support = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${tenant.id}/consultant/knowledge-documents`,
        headers: { cookie: adminCookie, 'content-type': multipart.contentType },
        payload: multipart.payload,
      });
      expect(support.statusCode).toBe(403);
      expect(await prisma.aiKnowledgeDocument.count()).toBe(0);
    });

    it('isola listagem/patch/delete entre tenants e rejeita extensão falsa', async () => {
      const suffix = randomUUID().slice(0, 8);
      const tenantA = await tenants.create({
        name: `consultant-kd-a-${suffix}`,
        displayName: 'Consultant KD A',
      });
      const tenantB = await tenants.create({
        name: `consultant-kd-b-${suffix}`,
        displayName: 'Consultant KD B',
      });
      await createPlatformUser({ email: `admin-kd-cross-${suffix}@api.test`, role: 'ADMIN' });
      const app = await buildTestApp();
      const cookie = await loginAs(app, `admin-kd-cross-${suffix}@api.test`);
      const multipart = buildMultipartPayload({
        fieldName: 'file',
        filename: 'segredo-b.md',
        mimeType: 'text/markdown',
        body: Buffer.from('# Segredo B\n\nconteúdo exclusivo de B', 'utf8'),
      });

      const createdB = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${tenantB.id}/consultant/knowledge-documents`,
        headers: { cookie, 'content-type': multipart.contentType },
        payload: multipart.payload,
      });
      expect(createdB.statusCode).toBe(201);
      const documentId = createdB.json().id as string;

      const listedA = await app.inject({
        method: 'GET',
        url: `/admin/tenants/${tenantA.id}/consultant/knowledge-documents`,
        headers: { cookie },
      });
      expect(listedA.json().data).toEqual([]);

      const patched = await app.inject({
        method: 'PATCH',
        url: `/admin/tenants/${tenantA.id}/consultant/knowledge-documents/${documentId}`,
        headers: { cookie },
        payload: { status: 'ACTIVE' },
      });
      expect(patched.statusCode).toBe(404);

      const removed = await app.inject({
        method: 'DELETE',
        url: `/admin/tenants/${tenantA.id}/consultant/knowledge-documents/${documentId}`,
        headers: { cookie },
      });
      expect(removed.statusCode).toBe(404);

      const stillOnB = await app.inject({
        method: 'GET',
        url: `/admin/tenants/${tenantB.id}/consultant/knowledge-documents`,
        headers: { cookie },
      });
      expect(stillOnB.json().data).toHaveLength(1);

      const fakeExt = buildMultipartPayload({
        fieldName: 'file',
        filename: 'malware.exe',
        mimeType: 'text/markdown',
        body: Buffer.from('# fake\n\nok', 'utf8'),
      });
      const rejected = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${tenantA.id}/consultant/knowledge-documents`,
        headers: { cookie, 'content-type': fakeExt.contentType },
        payload: fakeExt.payload,
      });
      expect(rejected.statusCode).toBe(422);
    });
  });
});
