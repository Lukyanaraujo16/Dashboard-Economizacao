import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

import { CompanyConsultantPage } from '../src/components/companies/company-consultant-page';
import type { Company } from '../src/services/admin/companies.types';
import type {
  ConsultantKnowledgeDocument,
  ConsultantKnowledgeEntry,
  ConsultantSettings,
} from '../src/services/admin/consultant.types';
import { ThemeProvider } from '../src/theme';
import {
  createAuthenticatedGetCurrentUser,
  mockAuthenticatedUser,
  renderWithAuth,
} from './helpers/render-with-auth';

const companyId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const company: Company = {
  id: companyId,
  name: 'alpha-co',
  displayName: 'Alpha Co',
  status: 'ACTIVE',
  createdAt: '2026-08-14T10:00:00.000Z',
  updatedAt: '2026-08-14T11:00:00.000Z',
  deactivatedAt: null,
  integration: null,
};

/** Empresa sem configuração individual: herda a configuração global. */
const inherited: ConsultantSettings = {
  configured: true,
  status: 'ACTIVE',
  disabledReason: null,
  companyName: 'Alpha Co',
  consultantEnabled: true,
  proactiveEnabled: false,
  proactiveEffective: false,
  hasTenantComplements: false,
  settingsVersion: null,
  provider: 'OPENAI',
  model: 'gpt-4o-mini',
  consultantName: 'Alfred',
  businessSegment: null,
  businessDescription: null,
  adminPrompt: null,
  tonePreset: 'PROFISSIONAL_OBJETIVO',
  tone: null,
  emojiPreference: 'MODERATE',
  globalEnabled: true,
  updatedAt: null,
};

const configured: ConsultantSettings = {
  ...inherited,
  hasTenantComplements: true,
  settingsVersion: 4,
  provider: 'ANTHROPIC',
  model: 'claude-sonnet-5',
  tonePreset: 'CONSULTIVO',
  emojiPreference: 'NONE',
  businessSegment: 'Varejo',
  businessDescription: 'Loja de bairro',
  adminPrompt: 'Considere sazonalidade de dezembro.',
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

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    replace: vi.fn(),
    push: vi.fn(),
  }),
  usePathname: () => `/empresas/${companyId}/consultor`,
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

function mockAdminFetch(input: {
  readonly company?: Company;
  readonly settings?: ConsultantSettings;
  readonly knowledge?: readonly ConsultantKnowledgeEntry[];
  readonly documents?: readonly ConsultantKnowledgeDocument[];
  readonly onPut?: (body: Record<string, unknown>) => Response | ConsultantSettings;
  readonly putBodies?: Record<string, unknown>[];
}) {
  let entries = [...(input.knowledge ?? [])];
  let documents = [...(input.documents ?? [])];
  return vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    const currentCompany = input.company ?? company;
    if (url.endsWith(`/admin/tenants/${currentCompany.id}`) && !url.includes('/consultant')) {
      return jsonResponse(currentCompany);
    }
    if (url.includes('/consultant/knowledge-documents')) {
      if (init?.method === 'POST') {
        const created: ConsultantKnowledgeDocument = {
          id: 'doc-new',
          title: 'Documento enviado',
          originalFileName: 'arquivo.md',
          mimeType: 'text/markdown',
          sizeBytes: 120,
          status: 'DISABLED',
          processingStatus: 'READY',
          chunkCount: 1,
          extractedCharCount: 80,
          processingErrorCode: null,
          createdAt: '2026-09-29T10:00:00.000Z',
          updatedAt: '2026-09-29T10:00:00.000Z',
          processedAt: '2026-09-29T10:00:00.000Z',
        };
        documents = [created, ...documents];
        return jsonResponse(created, 201);
      }
      if (url.match(/knowledge-documents\/[^/]+$/) && init?.method === 'DELETE') {
        const id = url.split('/').pop() ?? '';
        documents = documents.filter((item) => item.id !== id);
        return new Response(null, { status: 204 });
      }
      if (url.match(/knowledge-documents\/[^/]+$/) && init?.method === 'PATCH') {
        const id = url.split('/').pop() ?? '';
        const payload = JSON.parse(String(init.body)) as Partial<ConsultantKnowledgeDocument>;
        const current = documents.find((item) => item.id === id);
        if (!current) {
          return jsonResponse({ error: { code: 'NOT_FOUND', message: 'missing' } }, 404);
        }
        if (payload.status === 'ACTIVE' && current.processingStatus !== 'READY') {
          return jsonResponse(
            {
              error: {
                code: 'VALIDATION_ERROR',
                message: 'Somente documentos prontos podem ser ativados.',
              },
            },
            422,
          );
        }
        const updated = {
          ...current,
          ...payload,
          updatedAt: '2026-09-29T11:00:00.000Z',
        };
        documents = documents.map((item) => (item.id === updated.id ? updated : item));
        return jsonResponse(updated);
      }
      return jsonResponse({ data: documents });
    }
    if (url.includes('/consultant/knowledge') && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body)) as { title: string; content: string };
      const created: ConsultantKnowledgeEntry = {
        ...knowledge,
        title: payload.title,
        content: payload.content,
      };
      entries = [created, ...entries.filter((item) => item.id !== created.id)];
      return jsonResponse(created, 201);
    }
    if (url.includes('/consultant/knowledge/') && init?.method === 'DELETE') {
      const id = url.split('/').pop() ?? '';
      entries = entries.filter((item) => item.id !== id);
      return new Response(null, { status: 204 });
    }
    if (url.includes('/consultant/knowledge/') && init?.method === 'PATCH') {
      const id = url.split('/').pop() ?? '';
      const payload = JSON.parse(String(init.body)) as Partial<ConsultantKnowledgeEntry>;
      const current = entries.find((item) => item.id === id) ?? knowledge;
      const updated = { ...current, ...payload, updatedAt: '2026-09-24T15:00:00.000Z' };
      entries = entries.map((item) => (item.id === updated.id ? updated : item));
      return jsonResponse(updated);
    }
    if (url.includes('/consultant/knowledge')) {
      return jsonResponse({ data: entries });
    }
    if (url.includes('/consultant') && init?.method === 'PUT') {
      const payload = JSON.parse(String(init.body)) as Record<string, unknown>;
      input.putBodies?.push(payload);
      const custom = input.onPut?.(payload);
      if (custom instanceof Response) {
        return custom;
      }
      const base = input.settings ?? configured;
      const saved = custom ?? { ...base, ...payload };
      return jsonResponse(saved);
    }
    if (url.includes('/consultant')) {
      return jsonResponse(input.settings ?? configured);
    }
    return jsonResponse({}, 404);
  });
}

function renderPage(id = companyId) {
  return renderWithAuth(
    <ThemeProvider>
      <CompanyConsultantPage companyId={id} />
    </ThemeProvider>,
    {
      getCurrentUserAction: createAuthenticatedGetCurrentUser({
        ...mockAuthenticatedUser,
        role: 'ADMIN',
        tenantId: null,
      }),
      hydrateOnMount: true,
    },
  );
}

const GLOBAL_KEYS = [
  'provider',
  'model',
  'consultantName',
  'tonePreset',
  'tone',
  'emojiPreference',
  'guidelines',
  'status',
];

describe('UI admin Consultor por empresa (configuração global herdada)', () => {
  let confirmSpy: ReturnType<typeof vi.fn>;
  let alertSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.unstubAllGlobals();
    confirmSpy = vi.fn(() => true);
    alertSpy = vi.fn();
    vi.stubGlobal('confirm', confirmSpy);
    vi.stubGlobal('alert', alertSpy);
  });

  afterEach(() => {
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('empresa sem configuração individual mostra resumo herdado e switches, sem wizard', async () => {
    vi.stubGlobal('fetch', mockAdminFetch({ settings: inherited, knowledge: [] }));
    renderPage();

    const summary = await screen.findByTestId('consultant-global-summary');
    expect(within(summary).getByText('Alfred')).toBeTruthy();
    expect(within(summary).getByText('OpenAI · gpt-4o-mini')).toBeTruthy();
    expect(within(summary).getByText('Profissional e objetivo')).toBeTruthy();
    expect(within(summary).getByText('Usar com moderação')).toBeTruthy();
    expect(within(summary).getByText('Padrão do sistema')).toBeTruthy();
    expect(
      within(summary).getByRole('link', { name: 'Editar configuração global' }).getAttribute('href'),
    ).toBe('/configuracoes/consultor');

    expect(within(screen.getByTestId('consultant-status-line')).getByText('Ativo')).toBeTruthy();
    expect(screen.getByText('Status em Alpha Co')).toBeTruthy();
    const enabled = screen.getByRole('switch', { name: 'Consultor ativo nesta empresa' });
    expect((enabled as HTMLInputElement).checked).toBe(true);
    const proactive = screen.getByRole('switch', { name: 'Mensagens proativas' });
    expect((proactive as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText(/não cria gatilhos automaticamente/)).toBeTruthy();

    expect((screen.getByLabelText('Segmento') as HTMLInputElement).value).toBe('');
    expect(screen.getByLabelText('Observações da empresa')).toBeTruthy();
    expect(screen.getByText(/Não alteram as regras financeiras oficiais/)).toBeTruthy();
    expect(screen.getByTestId('consultant-knowledge')).toBeTruthy();
    expect(screen.getByTestId('consultant-knowledge-documents')).toBeTruthy();

    expect(screen.queryByTestId('consultant-empty-state')).toBeNull();
    expect(screen.queryByTestId('consultant-wizard-progress')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Criar Consultor' })).toBeNull();
    expect(screen.queryByLabelText('Motor de IA')).toBeNull();
    expect(screen.queryByLabelText('Nome do consultor')).toBeNull();
  });

  it('mostra versão e valores globais herdados quando há versão salva', async () => {
    vi.stubGlobal('fetch', mockAdminFetch({ settings: configured, knowledge: [] }));
    renderPage();
    const summary = await screen.findByTestId('consultant-global-summary');
    expect(within(summary).getByText('Anthropic · claude-sonnet-5')).toBeTruthy();
    expect(within(summary).getByText('Consultivo')).toBeTruthy();
    expect(within(summary).getByText('Não usar emojis')).toBeTruthy();
    expect(within(summary).getByText('v4')).toBeTruthy();
    expect((screen.getByLabelText('Segmento') as HTMLInputElement).value).toBe('Varejo');
  });

  it('alternar consultantEnabled envia somente esse campo', async () => {
    const putBodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', mockAdminFetch({ settings: inherited, putBodies }));
    renderPage();
    fireEvent.click(await screen.findByRole('switch', { name: 'Consultor ativo nesta empresa' }));

    expect(await screen.findByText('Consultor desativado nesta empresa.')).toBeTruthy();
    expect(putBodies).toEqual([{ consultantEnabled: false }]);
    expect(
      (screen.getByRole('switch', { name: 'Consultor ativo nesta empresa' }) as HTMLInputElement)
        .checked,
    ).toBe(false);
  });

  it('alternar proactiveEnabled envia somente esse campo', async () => {
    const putBodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', mockAdminFetch({ settings: inherited, putBodies }));
    renderPage();
    fireEvent.click(await screen.findByRole('switch', { name: 'Mensagens proativas' }));

    expect(await screen.findByText('Mensagens proativas ativadas.')).toBeTruthy();
    expect(putBodies).toEqual([{ proactiveEnabled: true }]);
  });

  it('salvar complementos envia apenas campos permitidos', async () => {
    const putBodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', mockAdminFetch({ settings: inherited, putBodies }));
    renderPage();

    fireEvent.change(await screen.findByLabelText('Segmento'), { target: { value: ' Clínica ' } });
    fireEvent.change(screen.getByLabelText('Descrição da empresa'), {
      target: { value: 'Atendimento infantil e adulto' },
    });
    fireEvent.change(screen.getByLabelText('Observações da empresa'), {
      target: { value: 'Considere sazonalidade.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar informações' }));

    expect(await screen.findByText('Informações da empresa salvas.')).toBeTruthy();
    expect(putBodies).toEqual([
      {
        businessSegment: 'Clínica',
        businessDescription: 'Atendimento infantil e adulto',
        adminPrompt: 'Considere sazonalidade.',
      },
    ]);
    for (const key of GLOBAL_KEYS) {
      expect(putBodies[0]).not.toHaveProperty(key);
    }
  });

  it('limpar complementos envia null', async () => {
    const putBodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', mockAdminFetch({ settings: configured, putBodies }));
    renderPage();
    fireEvent.change(await screen.findByLabelText('Segmento'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar informações' }));
    await waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0]).toEqual({
      businessSegment: null,
      businessDescription: 'Loja de bairro',
      adminPrompt: 'Considere sazonalidade de dezembro.',
    });
  });

  it('mostra erro de campo vindo do 422', async () => {
    vi.stubGlobal(
      'fetch',
      mockAdminFetch({
        settings: inherited,
        onPut: () =>
          jsonResponse(
            {
              error: {
                code: 'VALIDATION_ERROR',
                message: 'Dados inválidos.',
                details: [{ field: 'adminPrompt', issue: 'too_long' }],
              },
            },
            422,
          ),
      }),
    );
    renderPage();
    fireEvent.change(await screen.findByLabelText('Observações da empresa'), {
      target: { value: 'texto' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar informações' }));
    expect(await screen.findByText(/Informe observações com até 4000 caracteres/)).toBeTruthy();
    expect(screen.getByLabelText('Observações da empresa').getAttribute('aria-invalid')).toBe(
      'true',
    );
  });

  it('disabledReason GLOBAL mostra "Desativado globalmente"', async () => {
    vi.stubGlobal(
      'fetch',
      mockAdminFetch({
        settings: {
          ...inherited,
          status: 'DISABLED',
          disabledReason: 'GLOBAL',
          globalEnabled: false,
          proactiveEnabled: true,
          proactiveEffective: false,
        },
      }),
    );
    renderPage();
    const line = await screen.findByTestId('consultant-status-line');
    expect(within(line).getByText('Desativado globalmente')).toBeTruthy();
    expect(
      (screen.getByRole('switch', { name: 'Consultor ativo nesta empresa' }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    // Mostra a escolha gravada da empresa, não o efetivo, e avisa que está sem efeito.
    const proactive = screen.getByRole('switch', { name: 'Mensagens proativas' }) as HTMLInputElement;
    expect(proactive.checked).toBe(true);
    expect(screen.getByText(/sem efeito enquanto o Consultor estiver desativado/)).toBeTruthy();
  });

  it('disabledReason TENANT mostra "Desativado nesta empresa"', async () => {
    vi.stubGlobal(
      'fetch',
      mockAdminFetch({
        settings: {
          ...inherited,
          status: 'DISABLED',
          disabledReason: 'TENANT',
          consultantEnabled: false,
        },
      }),
    );
    renderPage();
    const line = await screen.findByTestId('consultant-status-line');
    expect(within(line).getByText('Desativado nesta empresa')).toBeTruthy();
  });

  it('knowledge permite criar, editar, desativar e excluir direto na página', async () => {
    vi.stubGlobal('fetch', mockAdminFetch({ settings: inherited, knowledge: [] }));
    renderPage();

    fireEvent.change(await screen.findByLabelText('Título'), {
      target: { value: 'Meta interna de faturamento' },
    });
    fireEvent.change(screen.getByLabelText('Informação'), {
      target: { value: 'A meta interna de faturamento mensal é de R$ 250.000,00.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar conhecimento' }));
    expect(await screen.findByText('Conhecimento adicionado')).toBeTruthy();
    expect((screen.getByLabelText('Título') as HTMLInputElement).value).toBe('');

    const item = screen.getByTestId('knowledge-k-1');
    fireEvent.click(within(item).getByRole('button', { name: 'Editar' }));
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Política revisada' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar conhecimento' }));
    expect(await screen.findByText('Conhecimento atualizado.')).toBeTruthy();

    fireEvent.click(within(screen.getByTestId('knowledge-k-1')).getByRole('button', { name: 'Desativar' }));
    expect(await screen.findByText('Conhecimento desativado.')).toBeTruthy();
    fireEvent.click(within(screen.getByTestId('knowledge-k-1')).getByRole('button', { name: 'Excluir' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }));
    expect(await screen.findByText('Conhecimento excluído.')).toBeTruthy();
  });

  it('empresa inexistente (404) mostra "Empresa não encontrada." sem retry nem controles', async () => {
    const missingId = '00000000-0000-4000-8000-000000000099';
    const notFound = () =>
      Promise.resolve(jsonResponse({ error: { code: 'NOT_FOUND', message: 'Empresa não encontrada.' } }, 404));
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.endsWith(`/admin/tenants/${missingId}`) || url.endsWith(`/admin/tenants/${missingId}/consultant`)) {
        return notFound();
      }
      return Promise.resolve(jsonResponse({ data: [] }));
    });
    vi.stubGlobal('fetch', fetchMock);

    renderPage(missingId);
    expect(await screen.findByText('Empresa não encontrada.')).toBeTruthy();
    expect(screen.queryByText('Não foi possível carregar o consultor.')).toBeNull();
    expect(screen.queryByRole('button', { name: /tentar novamente/i })).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Consultor Financeiro' })).toBeNull();
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).endsWith(`/admin/tenants/${missingId}/consultant`)),
    ).toBe(true);
    // Nada é gravado para uma empresa inexistente.
    expect(
      fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'PUT'),
    ).toBe(false);
  });

  it('mostra erro quando o carregamento falha', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        if (url.endsWith(`/admin/tenants/${companyId}`)) {
          return Promise.resolve(jsonResponse(company));
        }
        return Promise.resolve(jsonResponse({ error: { code: 'UNAVAILABLE', message: 'x' } }, 503));
      }),
    );

    renderPage();
    expect(await screen.findByText('Não foi possível carregar o consultor.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Consultor Financeiro' })).toBeNull();
    // Falha transitória (≠ 404) oferece nova tentativa.
    expect(screen.getByRole('button', { name: /tentar novamente/i })).toBeTruthy();
  });
});
