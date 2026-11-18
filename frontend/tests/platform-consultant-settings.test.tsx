import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

import { PlatformConsultantPage } from '../src/components/settings/platform-consultant-page';
import { PlatformConsultantSettingsPage } from '../src/components/settings/platform-consultant-settings-page';
import type {
  ConsultantGlobalSettings,
  ConsultantGlobalSettingsVersion,
  ConsultantOptions,
} from '../src/services/admin/consultant.types';
import { ThemeProvider } from '../src/theme';
import {
  createAuthenticatedGetCurrentUser,
  mockAuthenticatedUser,
  renderWithAuth,
} from './helpers/render-with-auth';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/configuracoes/consultor',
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

const options: ConsultantOptions = {
  providers: [
    { id: 'OPENAI', label: 'OpenAI', models: [{ id: 'gpt-4o-mini', label: 'gpt-4o-mini' }] },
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
    { id: 'CONSULTIVO', label: 'Consultivo' },
    { id: 'PERSONALIZADO', label: 'Personalizado' },
  ],
  emojiPreferences: [
    { id: 'NONE', label: 'Não usar emojis' },
    { id: 'MODERATE', label: 'Usar com moderação' },
  ],
};

const current: ConsultantGlobalSettings = {
  version: 3,
  enabled: true,
  provider: 'OPENAI',
  model: 'gpt-4o-mini',
  consultantName: 'Alfred',
  tonePreset: 'PROFISSIONAL_OBJETIVO',
  tone: null,
  emojiPreference: 'MODERATE',
  guidelines: null,
  updatedAt: '2026-11-10T12:00:00.000Z',
};

function version(
  n: number,
  extra: Partial<ConsultantGlobalSettingsVersion> = {},
): ConsultantGlobalSettingsVersion {
  return {
    version: n,
    enabled: true,
    provider: 'OPENAI',
    model: 'gpt-4o-mini',
    consultantName: 'Alfred',
    tonePreset: 'PROFISSIONAL_OBJETIVO',
    tone: null,
    emojiPreference: 'MODERATE',
    guidelines: null,
    restoredFromVersion: null,
    createdAt: `2026-11-0${n}T12:00:00.000Z`,
    createdByName: 'Ana Admin',
    ...extra,
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type MockInput = {
  readonly onPut?: (body: Record<string, unknown>) => Response;
  readonly putBodies?: Record<string, unknown>[];
  readonly restoreCalls?: string[];
};

function mockFetch(input: MockInput = {}) {
  let settings: ConsultantGlobalSettings = current;
  let versions: ConsultantGlobalSettingsVersion[] = [
    version(3, { restoredFromVersion: 1 }),
    version(2, { consultantName: 'Clara', createdByName: null }),
    version(1),
  ];
  return vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/admin/consultant/options')) {
      return jsonResponse(options);
    }
    if (url.endsWith('/admin/consultant/providers')) {
      return jsonResponse({ data: [] });
    }
    if (url.includes('/admin/consultant/settings/versions') && init?.method === 'POST') {
      input.restoreCalls?.push(url);
      const n = Number(url.split('/').at(-2));
      const source = versions.find((item) => item.version === n)!;
      const nextVersion = versions.length + 1;
      settings = { ...settings, consultantName: source.consultantName, version: nextVersion };
      versions = [version(nextVersion, { ...source, version: nextVersion, restoredFromVersion: n }), ...versions];
      return jsonResponse(settings);
    }
    if (url.includes('/admin/consultant/settings/versions')) {
      return jsonResponse({
        data: versions,
        pagination: { limit: 20, offset: 0, total: versions.length, hasMore: false },
      });
    }
    if (url.endsWith('/admin/consultant/settings') && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      input.putBodies?.push(body);
      if (input.onPut) {
        return input.onPut(body);
      }
      const nextVersion = versions.length + 1;
      settings = { ...(body as unknown as ConsultantGlobalSettings), version: nextVersion, updatedAt: null };
      versions = [version(nextVersion), ...versions];
      return jsonResponse(settings);
    }
    if (url.endsWith('/admin/consultant/settings')) {
      return jsonResponse(settings);
    }
    return jsonResponse({}, 404);
  });
}

function renderPage(node: ReactNode = <PlatformConsultantSettingsPage />) {
  return renderWithAuth(<ThemeProvider>{node}</ThemeProvider>, {
    getCurrentUserAction: createAuthenticatedGetCurrentUser({
      ...mockAuthenticatedUser,
      role: 'ADMIN',
      tenantId: null,
    }),
    hydrateOnMount: true,
  });
}

describe('Configurações → Consultor IA (configuração global)', () => {
  let confirmSpy: ReturnType<typeof vi.fn>;
  let alertSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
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

  it('carrega a configuração global, a versão atual e o histórico', async () => {
    vi.stubGlobal('fetch', mockFetch());
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Consultor IA', level: 1 })).toBeTruthy();
    expect(screen.getByText(/Versão atual: v3/)).toBeTruthy();
    expect((screen.getByLabelText(/Nome do consultor/) as HTMLInputElement).value).toBe('Alfred');
    expect((screen.getByLabelText('Motor de IA') as HTMLSelectElement).value).toBe('OPENAI');
    expect(
      (screen.getByRole('switch', { name: 'Consultor habilitado na plataforma' }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(screen.getByText(/nunca substituem as regras financeiras oficiais/)).toBeTruthy();
    expect(screen.getByText(/Não inclua dados de uma empresa específica/)).toBeTruthy();
    expect(screen.queryByLabelText(/Tom personalizado/)).toBeNull();

    const v3 = await screen.findByTestId('consultant-version-3');
    expect(within(v3).getByText('Atual')).toBeTruthy();
    expect(within(v3).getByText(/restaurada da v1/)).toBeTruthy();
    expect(within(v3).getByText(/por Ana Admin/)).toBeTruthy();
    expect(within(v3).queryByRole('button', { name: /Restaurar/ })).toBeNull();
    const v2 = screen.getByTestId('consultant-version-2');
    expect(within(v2).getByText(/por —/)).toBeTruthy();
    expect(within(v2).getByRole('button', { name: 'Restaurar versão 2' })).toBeTruthy();
  });

  it('trocar provedor filtra os modelos', async () => {
    vi.stubGlobal('fetch', mockFetch());
    renderPage();
    fireEvent.change(await screen.findByLabelText('Motor de IA'), {
      target: { value: 'ANTHROPIC' },
    });
    const model = screen.getByLabelText('Modelo') as HTMLSelectElement;
    expect(model.value).toBe('claude-sonnet-5');
    expect(within(model).queryByRole('option', { name: 'gpt-4o-mini' })).toBeNull();
  });

  it('exige texto do tom PERSONALIZADO antes de enviar', async () => {
    const putBodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', mockFetch({ putBodies }));
    renderPage();
    fireEvent.change(await screen.findByLabelText('Tom'), { target: { value: 'PERSONALIZADO' } });
    expect(screen.getByLabelText(/Tom personalizado/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Salvar configuração global' }));

    expect(await screen.findByText('Descreva o tom personalizado.')).toBeTruthy();
    expect(putBodies).toHaveLength(0);
  });

  it('salva o body completo e mostra a nova versão', async () => {
    const putBodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', mockFetch({ putBodies }));
    renderPage();

    fireEvent.change(await screen.findByLabelText(/Nome do consultor/), {
      target: { value: ' Clara ' },
    });
    fireEvent.change(screen.getByLabelText('Tom'), { target: { value: 'PERSONALIZADO' } });
    fireEvent.change(screen.getByLabelText(/Tom personalizado/), {
      target: { value: 'Direto e cordial' },
    });
    fireEvent.change(screen.getByLabelText('Emojis'), { target: { value: 'NONE' } });
    fireEvent.change(screen.getByLabelText(/Diretrizes gerais/), {
      target: { value: 'Sempre cite o período analisado.' },
    });
    fireEvent.click(screen.getByRole('switch', { name: 'Consultor habilitado na plataforma' }));
    fireEvent.click(screen.getByRole('button', { name: 'Salvar configuração global' }));

    expect(await screen.findByText('Configuração global salva (versão 4).')).toBeTruthy();
    expect(putBodies).toEqual([
      {
        enabled: false,
        provider: 'OPENAI',
        model: 'gpt-4o-mini',
        consultantName: 'Clara',
        tonePreset: 'PERSONALIZADO',
        tone: 'Direto e cordial',
        emojiPreference: 'NONE',
        guidelines: 'Sempre cite o período analisado.',
      },
    ]);
    expect(screen.getByText(/Versão atual: v4/)).toBeTruthy();
    expect(await screen.findByTestId('consultant-version-4')).toBeTruthy();
  });

  it('envia tone null quando o preset não é PERSONALIZADO', async () => {
    const putBodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', mockFetch({ putBodies }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Salvar configuração global' }));
    await waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0]).toMatchObject({ tone: null, guidelines: null, tonePreset: 'PROFISSIONAL_OBJETIVO' });
  });

  it('mostra erros de campo do 422', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({
        onPut: () =>
          jsonResponse(
            {
              error: {
                code: 'VALIDATION_ERROR',
                message: 'Dados inválidos.',
                details: [{ field: 'guidelines', issue: 'too_long' }],
              },
            },
            422,
          ),
      }),
    );
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Salvar configuração global' }));
    expect(await screen.findByText(/As diretrizes podem ter até 4000 caracteres/)).toBeTruthy();
    expect(screen.getByLabelText(/Diretrizes gerais/).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Verifique os campos destacados.')).toBeTruthy();
  });

  it('mostra a mensagem do 409', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetch({
        onPut: () =>
          jsonResponse(
            {
              error: {
                code: 'CONFLICT',
                message: 'Configure uma credencial da Anthropic antes de habilitar o Consultor.',
              },
            },
            409,
          ),
      }),
    );
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Salvar configuração global' }));
    expect(
      await screen.findByText('Configure uma credencial da Anthropic antes de habilitar o Consultor.'),
    ).toBeTruthy();
  });

  it('restaura uma versão somente após confirmação inline', async () => {
    const restoreCalls: string[] = [];
    vi.stubGlobal('fetch', mockFetch({ restoreCalls }));
    renderPage();

    const v2 = await screen.findByTestId('consultant-version-2');
    fireEvent.click(within(v2).getByRole('button', { name: 'Restaurar versão 2' }));
    const confirmGroup = within(v2).getByRole('group', {
      name: 'Confirmar restauração da versão 2',
    });
    fireEvent.click(within(confirmGroup).getByRole('button', { name: 'Cancelar' }));
    expect(restoreCalls).toHaveLength(0);

    fireEvent.click(within(v2).getByRole('button', { name: 'Restaurar versão 2' }));
    fireEvent.click(within(v2).getByRole('button', { name: 'Confirmar restauração' }));

    expect(await screen.findByText('Versão 2 restaurada como versão 4.')).toBeTruthy();
    expect(restoreCalls).toEqual(['/admin/consultant/settings/versions/2/restore']);
    expect((screen.getByLabelText(/Nome do consultor/) as HTMLInputElement).value).toBe('Clara');
    const v4 = await screen.findByTestId('consultant-version-4');
    expect(within(v4).getByText(/restaurada da v2/)).toBeTruthy();
    expect(within(v4).getByText('Atual')).toBeTruthy();

    // Um save posterior não deixa a mensagem antiga de restauração na tela.
    fireEvent.click(screen.getByRole('button', { name: 'Salvar configuração global' }));
    await waitFor(() => expect(screen.queryByText('Versão 2 restaurada como versão 4.')).toBeNull());
  });

  it('a página composta mantém as credenciais abaixo da configuração global', async () => {
    vi.stubGlobal('fetch', mockFetch());
    renderPage(<PlatformConsultantPage />);
    expect(await screen.findByRole('heading', { name: 'Consultor IA', level: 1 })).toBeTruthy();
    expect(
      await screen.findByRole('heading', { name: 'Credenciais do Consultor', level: 2 }),
    ).toBeTruthy();
  });
});
