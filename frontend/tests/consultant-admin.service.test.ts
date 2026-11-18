import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  adminConsultantOptionsPath,
  adminTenantConsultantKnowledgeEntryPath,
  adminTenantConsultantKnowledgePath,
  adminTenantConsultantPath,
} from '../src/lib/api-config';
import {
  consultantKnowledgeUserMessage,
  createTenantConsultantKnowledge,
  defaultModelForProvider,
  deleteTenantConsultantKnowledge,
  getConsultantOptions,
  getConsultantGlobalSettings,
  getTenantConsultant,
  isValidProviderModel,
  listConsultantGlobalVersions,
  listTenantConsultantKnowledge,
  restoreConsultantGlobalVersion,
  updateConsultantGlobalSettings,
  updateTenantConsultant,
  updateTenantConsultantKnowledge,
} from '../src/services/admin/consultant';
import { ConsultantRequestError } from '../src/services/admin/consultant.types';
import type {
  ConsultantGlobalSettings,
  ConsultantKnowledgeEntry,
  ConsultantOptions,
  ConsultantSettings,
} from '../src/services/admin/consultant.types';

const tenantId = '11111111-1111-4111-8111-111111111111';

const options: ConsultantOptions = {
  providers: [
    {
      id: 'OPENAI',
      label: 'OpenAI',
      models: [{ id: 'gpt-4o-mini', label: 'gpt-4o-mini' }],
    },
    {
      id: 'ANTHROPIC',
      label: 'Anthropic',
      models: [
        { id: 'claude-sonnet-5', label: 'claude-sonnet-5' },
        { id: 'claude-sonnet-4-5', label: 'claude-sonnet-4-5' },
      ],
    },
  ],
  tonePresets: [
    { id: 'PROFISSIONAL_OBJETIVO', label: 'Profissional e objetivo' },
    { id: 'PERSONALIZADO', label: 'Personalizado' },
  ],
  emojiPreferences: [
    { id: 'NONE', label: 'Não usar emojis' },
    { id: 'MODERATE', label: 'Usar com moderação' },
    { id: 'FREE', label: 'Usar livremente' },
  ],
};

const settings: ConsultantSettings = {
  configured: true,
  status: 'ACTIVE',
  disabledReason: null,
  companyName: 'Alpha Co',
  consultantEnabled: true,
  proactiveEnabled: false,
  proactiveEffective: false,
  hasTenantComplements: true,
  settingsVersion: 3,
  provider: 'OPENAI',
  model: 'gpt-4o-mini',
  consultantName: 'Alfred',
  businessSegment: 'Varejo',
  businessDescription: 'Loja de bairro',
  adminPrompt: 'Seja objetivo',
  tonePreset: 'PROFISSIONAL_OBJETIVO',
  tone: null,
  emojiPreference: 'MODERATE',
  globalEnabled: true,
  updatedAt: null,
};

const globalSettings: ConsultantGlobalSettings = {
  version: 2,
  enabled: true,
  provider: 'OPENAI',
  model: 'gpt-4o-mini',
  consultantName: 'Alfred',
  tonePreset: 'CONSULTIVO',
  tone: null,
  emojiPreference: 'NONE',
  guidelines: null,
  updatedAt: '2026-11-10T12:00:00.000Z',
};

const knowledge: ConsultantKnowledgeEntry = {
  id: 'k-1',
  title: 'Política de crédito',
  content: 'Prazo padrão de 30 dias.',
  contentType: 'TEXT',
  status: 'ACTIVE',
  createdAt: '2026-09-20T10:00:00.000Z',
  updatedAt: '2026-09-21T10:00:00.000Z',
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('admin consultant service', () => {
  it('getConsultantOptions usa credentials include', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(options)));

    await getConsultantOptions();

    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(url).toBe(adminConsultantOptionsPath());
    expect(init?.credentials).toBe('include');
    expect(init?.method).toBe('GET');
  });

  it('get/update settings usam same-origin e PUT', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(settings))
      .mockResolvedValueOnce(jsonResponse({ ...settings, tone: 'direto' }));
    vi.stubGlobal('fetch', fetchMock);

    await getTenantConsultant(tenantId);
    await updateTenantConsultant(tenantId, {
      consultantEnabled: false,
      businessSegment: null,
      // Campos geridos globalmente nunca podem vazar no body, mesmo se enviados por engano.
      ...({ provider: 'ANTHROPIC', model: 'x', consultantName: 'Clara' } as object),
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(adminTenantConsultantPath(tenantId));
    expect(fetchMock.mock.calls[1]?.[0]).toBe(adminTenantConsultantPath(tenantId));
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('PUT');
    expect(fetchMock.mock.calls[1]?.[1]?.credentials).toBe('include');
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      consultantEnabled: false,
      businessSegment: null,
    });
  });

  it('knowledge CRUD usa credentials include', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ data: [knowledge] }))
      .mockResolvedValueOnce(jsonResponse(knowledge, 201))
      .mockResolvedValueOnce(jsonResponse({ ...knowledge, title: 'Atualizado' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await listTenantConsultantKnowledge(tenantId);
    await createTenantConsultantKnowledge(tenantId, {
      title: 'Meta interna de faturamento',
      content: 'A meta interna de faturamento mensal da Clínica Life é de R$ 250.000,00.',
    });
    await updateTenantConsultantKnowledge(tenantId, knowledge.id, { title: 'Atualizado' });
    await deleteTenantConsultantKnowledge(tenantId, knowledge.id);

    expect(fetchMock.mock.calls[0]?.[0]).toBe(adminTenantConsultantKnowledgePath(tenantId));
    expect(fetchMock.mock.calls[1]?.[0]).toBe(adminTenantConsultantKnowledgePath(tenantId));
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      title: 'Meta interna de faturamento',
      content: 'A meta interna de faturamento mensal da Clínica Life é de R$ 250.000,00.',
    });
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      adminTenantConsultantKnowledgeEntryPath(tenantId, knowledge.id),
    );
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe('PATCH');
    expect(fetchMock.mock.calls[3]?.[1]?.method).toBe('DELETE');
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.credentials).toBe('include');
    }
  });

  it('aceita lista de knowledge como array nu', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse([knowledge])));
    await expect(listTenantConsultantKnowledge(tenantId)).resolves.toEqual([knowledge]);
  });

  it('mensagem de validação de knowledge aponta o campo', () => {
    expect(
      consultantKnowledgeUserMessage(
        new ConsultantRequestError('validation', 'Verifique os dados informados.', {
          details: [{ field: 'title', issue: 'required' }],
        }),
        'fallback',
      ),
    ).toBe('Informe um título válido.');
    expect(
      consultantKnowledgeUserMessage(
        new ConsultantRequestError('validation', 'Verifique os dados informados.', {
          details: [{ field: 'content', issue: 'required' }],
        }),
        'fallback',
      ),
    ).toBe('Informe o conteúdo do conhecimento.');
    expect(
      consultantKnowledgeUserMessage(
        new ConsultantRequestError('forbidden', 'Você não tem permissão para esta operação.'),
        'fallback',
      ),
    ).toBe('Você não tem permissão para esta operação.');
  });

  it('422 mapeia envelope de validação', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Dados inválidos.',
              details: [{ field: 'model', issue: 'not_allowed' }],
            },
          },
          422,
        ),
      ),
    );

    await expect(
      updateTenantConsultant(tenantId, { businessSegment: 'x'.repeat(200) }),
    ).rejects.toMatchObject({ kind: 'validation' });
  });

  it('default do catálogo valida combinação provider/model', () => {
    expect(defaultModelForProvider(options, 'OPENAI')).toBe('gpt-4o-mini');
    expect(defaultModelForProvider(options, 'ANTHROPIC')).toBe('claude-sonnet-5');
    expect(isValidProviderModel(options, 'OPENAI', 'claude-sonnet-5')).toBe(false);
    expect(isValidProviderModel(options, 'ANTHROPIC', 'claude-sonnet-5')).toBe(true);
  });

  it('configuração global: GET, PUT com body completo, versões e restauração', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(globalSettings))
      .mockResolvedValueOnce(jsonResponse({ ...globalSettings, version: 3 }))
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            {
              ...globalSettings,
              version: 3,
              restoredFromVersion: null,
              createdAt: '2026-11-10T12:00:00.000Z',
              createdByName: 'Ana',
            },
          ],
          pagination: { limit: 20, offset: 0, total: 1, hasMore: false },
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ ...globalSettings, version: 4 }));
    vi.stubGlobal('fetch', fetchMock);

    await getConsultantGlobalSettings();
    await updateConsultantGlobalSettings({
      enabled: true,
      provider: 'OPENAI',
      model: 'gpt-4o-mini',
      consultantName: 'Alfred',
      tonePreset: 'CONSULTIVO',
      tone: null,
      emojiPreference: 'NONE',
      guidelines: null,
    });
    const page = await listConsultantGlobalVersions({ limit: 20, offset: 0 });
    const restored = await restoreConsultantGlobalVersion(2);

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/admin/consultant/settings');
    expect(fetchMock.mock.calls[0]?.[1]?.credentials).toBe('include');
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('PUT');
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      enabled: true,
      provider: 'OPENAI',
      model: 'gpt-4o-mini',
      consultantName: 'Alfred',
      tonePreset: 'CONSULTIVO',
      tone: null,
      emojiPreference: 'NONE',
      guidelines: null,
    });
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      '/admin/consultant/settings/versions?limit=20&offset=0',
    );
    expect(page.data[0]?.createdByName).toBe('Ana');
    expect(fetchMock.mock.calls[3]?.[0]).toBe('/admin/consultant/settings/versions/2/restore');
    expect(fetchMock.mock.calls[3]?.[1]?.method).toBe('POST');
    expect(restored.version).toBe(4);
  });
});
