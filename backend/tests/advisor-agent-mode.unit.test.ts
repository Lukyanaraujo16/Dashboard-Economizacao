/**
 * ADR-051 — modo agente: histórico real, tools oficiais, tenant do runtime.
 */
import { describe, expect, it } from 'vitest';

import { Prisma } from '../src/generated/prisma/client.js';
import { createIaProviderRegistry } from '../src/infrastructure/ai/ia-provider-registry.js';
import { createFakeIaProvider } from '../src/infrastructure/ai/fake-ia-provider.js';
import { createOpenAiProvider } from '../src/infrastructure/ai/openai-provider.js';
import { createAnthropicProvider } from '../src/infrastructure/ai/anthropic-provider.js';
import type { GenerationInput, GenerationOutput, IaProvider } from '../src/infrastructure/ai/types.js';
import { createAdvisorAgentToolExecutor, summarizeAgentMonth } from '../src/modules/advisor/domain/advisor-agent-tools.js';
import {
  createAdvisorDashboardToolExecutor,
  listAdvisorDashboardToolDefinitions,
  isNonOperationalExpenseCategory,
  summarizeMonthCheckup,
  summarizeMonthExpensesByCategory,
} from '../src/modules/advisor/domain/advisor-dashboard-tools.js';
import type {
  DashboardExpectedPayableDetailsResponse,
  DashboardMonthlyCashFlowResponse,
} from '../src/modules/dashboard/domain/types.js';
import { buildAdvisorAgentInstructions } from '../src/modules/advisor/domain/advisor-agent-instructions.js';
import { AI_PROVIDER_MODEL_CATALOG } from '../src/modules/advisor/domain/ai-provider-models.js';
import type { ConsultantSettingsView } from '../src/modules/advisor/domain/effective-consultant-config.js';
import type { AiMessageRecord, AiRunRecord } from '../src/modules/advisor/domain/types.js';
import { createAllowAllConsultantRateLimiter } from '../src/modules/advisor/services/consultant-rate-limiter.js';
import {
  normalizeAdvisorAgentMarkdown,
  buildAdvisorAgentBlocks,
  ADVISOR_AGENT_EMPTY_ANSWER,
  ADVISOR_AGENT_MAX_TOOL_ROUNDS,
  ADVISOR_AGENT_REPETITION_NUDGE,
  buildAdvisorAgentAcceptedOfferBlock,
  extractAdvisorAgentOffer,
  isAdvisorAgentConfirmation,
  isAdvisorAgentRepetition,
  runAdvisorAgentLoop,
} from '../src/modules/advisor/services/run-advisor-agent.js';
import { createSendAdvisorMessage } from '../src/modules/advisor/services/send-advisor-message.js';
import {
  stripAdvisorAgentScopeNotes,
  summarizeAdvisorAgentScope,
} from '../src/modules/advisor/domain/advisor-agent-scope-summary.js';
import type { MonthlyCashFlow } from '../src/modules/analytics/domain/types.js';
import {
  createAdvisorCompanyMemoryToolExecutor,
  type AdvisorCompanyMemoryStore,
} from '../src/modules/advisor/domain/advisor-company-memory.js';

const NOW = new Date('2026-11-04T15:00:00.000Z');
const d = (value: string) => new Prisma.Decimal(value);

function flow(monthKey: string, inflows: string, receivables: string): MonthlyCashFlow {
  return {
    tenantId: 'tenant-a',
    monthKey,
    costCenterCashSplit: true,
    realized: { inflows: d(inflows), outflows: d('100'), result: d(inflows).minus('100') },
    expected: { receivables: d(receivables), payables: d('50'), result: d(receivables).minus('50') },
    overdue: {
      receivables: d('0'),
      payables: d('0'),
      ofMonth: { receivables: d('0'), payables: d('0') },
    },
    realizedByCategory: { inflows: null, outflows: null },
    stock: {
      receivables: { open: d('187526.07'), overdue: d('0'), dueToday: d('0'), upcoming: d('187526.07') },
      payables: { open: d('174601.67'), overdue: d('0'), dueToday: d('0'), upcoming: d('174601.67') },
    },
  } as unknown as MonthlyCashFlow;
}

const FLOWS: Record<string, MonthlyCashFlow> = {
  '2026-08': flow('2026-08', '900000', '100000'),
  '2026-11': flow('2026-11', '300000', '200000'),
};

function agentTools(seenTenants: string[]) {
  return createAdvisorAgentToolExecutor({
    deps: {
      cashFlow: {
        async getMonthlyCashFlow({ tenantId, monthKey }) {
          seenTenants.push(tenantId);
          return FLOWS[monthKey ?? ''] ?? flow(monthKey ?? '2026-01', '0', '0');
        },
      },
      analytics: {
        async getFinancialStockSnapshot() {
          throw new Error('não usado');
        },
      },
      costCenters: {
        async listByTenant() {
          return [{ id: 'cc-1', name: 'Jacaraípe', code: null, active: true }];
        },
      },
    },
  });
}

/** Provider roteirizado: cada passo recebe o input e decide a saída. */
function scriptedProvider(steps: Array<(input: GenerationInput) => GenerationOutput>) {
  const inputs: GenerationInput[] = [];
  const provider: IaProvider = {
    id: 'OPENAI',
    async generate(input) {
      inputs.push(input);
      const step = steps.shift();
      if (step === undefined) throw new Error('roteiro esgotado');
      return step(input);
    },
  };
  return { provider, inputs };
}

const usage = { inputTokens: 10, outputTokens: 5 };

function createHarness(
  provider: IaProvider,
  seenTenants: string[],
  settingsOverrides: Partial<ConsultantSettingsView> = {},
  companyMemory?: Pick<AdvisorCompanyMemoryStore, 'list'>,
) {
  const messages: AiMessageRecord[] = [];
  // Trilha em memória: guarda o scopeSummary por resposta, como ai_analytical_results.
  const scopes = new Map<string, string>();
  const runs: AiRunRecord[] = [];
  let seq = 0;
  const settings: ConsultantSettingsView & { id: string } = {
    id: 'set-a',
    tenantId: 'tenant-a',
    provider: 'OPENAI',
    model: AI_PROVIDER_MODEL_CATALOG.OPENAI.defaultModel,
    businessSegment: null,
    businessDescription: null,
    consultantName: null,
    adminPrompt: null,
    tonePreset: 'PROFISSIONAL_OBJETIVO',
    tone: null,
    emojiPreference: 'MODERATE',
    status: 'ACTIVE',
    ...settingsOverrides,
  };
  const send = createSendAdvisorMessage({
    settings: { findSettingsByTenant: async (tenantId) => (tenantId === 'tenant-a' ? settings : null) },
    conversations: {
      async findConversation(tenantId, userId, conversationId) {
        return {
          id: conversationId,
          tenantId,
          userId,
          status: 'OPEN',
          title: 't',
          analyticalContext: null,
          startedAt: NOW,
          lastMessageAt: NOW,
          createdAt: NOW,
          updatedAt: NOW,
        };
      },
      async createMessage(tenantId, conversationId, message) {
        const created: AiMessageRecord = {
          id: `msg-${++seq}`,
          tenantId,
          conversationId,
          senderType: message.senderType,
          content: message.content,
          messageType: 'TEXT',
          createdAt: NOW,
        };
        messages.push(created);
        return created;
      },
      updateConversationTitle: async () => {
        throw new Error('não usado');
      },
      listMessages: async (tenantId, conversationId) =>
        messages.filter((m) => m.tenantId === tenantId && m.conversationId === conversationId),
      saveAnalyticalContext: async () => true,
    },
    runs: {
      async createRun(tenantId, run) {
        const created = { id: `run-${++seq}`, tenantId, ...run } as unknown as AiRunRecord;
        runs.push(created);
        return created;
      },
      async updateRun(_tenantId, runId, patch) {
        const current = runs.find((r) => r.id === runId)!;
        return { ...current, ...patch };
      },
    },
    context: {
      withDocumentKnowledge: async (built) => built,
      async build() {
        return {
          tenantId: 'tenant-a',
          monthKey: '2026-11',
          blocks: [
            { type: 'PLATFORM_INSTRUCTIONS', content: 'LEGADO', trustLevel: 'PLATFORM' },
            { type: 'CONVERSATION_HISTORY', content: 'USER: velho', trustLevel: 'UNTRUSTED' },
            { type: 'USER_QUESTION', content: 'pergunta', trustLevel: 'UNTRUSTED' },
          ],
        };
      },
    },
    providers: createIaProviderRegistry({
      openai: provider,
      anthropic: createFakeIaProvider({ id: 'ANTHROPIC' }),
    }),
    rateLimiter: createAllowAllConsultantRateLimiter(),
    agent: { tools: agentTools(seenTenants), ...(companyMemory ? { companyMemory } : {}) },
    analyticalResults: {
      async record(_tenantId, input) {
        if (input.consultantMessageId && input.scopeSummary) {
          scopes.set(input.consultantMessageId, input.scopeSummary);
        }
        return { id: `res-${++seq}` };
      },
      findScopeSummariesByConversation: async () => scopes,
    },
  });
  return { send, messages, scopes, runs };
}

const ask = (question: string) => ({
  tenantId: 'tenant-a',
  userId: 'user-a',
  conversationId: 'conv-a',
  question,
  now: NOW,
});

describe('modo agente — conversa multi-turno', () => {
  it('"faturamento de agosto" → "e desse mês?" responde com histórico real e tool oficial', async () => {
    const seenTenants: string[] = [];
    const { provider, inputs } = scriptedProvider([
      () => ({
        text: '',
        usage,
        toolCalls: [
          {
            id: 'c1',
            name: 'financial_month_summary',
            // tenantId no argumento é ignorado: o executor usa o runtime.
            arguments: { monthKey: '2026-08' },
          },
        ],
      }),
      (input) => {
        const result = JSON.parse(input.toolRounds![0]!.results[0]!.content) as { billing: string };
        return { text: `Faturamento de agosto/2026: ${result.billing}`, usage };
      },
      (input) => {
        // O modelo vê o turno anterior como conversa real e resolve "desse mês" sozinho.
        expect(input.conversation).toEqual([
          { role: 'user', content: 'qual foi meu faturamento de agosto?' },
          {
            role: 'assistant',
            content:
              'Faturamento de agosto/2026: 1000000\n\n[Filtros usados nesta resposta: centro de custo = empresa inteira; mês = 2026-08]',
          },
        ]);
        return {
          text: '',
          usage,
          toolCalls: [{ id: 'c2', name: 'financial_month_summary', arguments: { monthKey: '2026-11' } }],
        };
      },
      (input) => {
        const result = JSON.parse(input.toolRounds![0]!.results[0]!.content) as { billing: string };
        return { text: `Faturamento de novembro/2026: ${result.billing}`, usage };
      },
    ]);
    const { send } = createHarness(provider, seenTenants);

    const first = await send.execute(ask('qual foi meu faturamento de agosto?'));
    expect(first.consultantMessage.content).toBe('Faturamento de agosto/2026: 1000000');

    const second = await send.execute(ask('e desse mês?'));
    expect(second.consultantMessage.content).toBe('Faturamento de novembro/2026: 500000');
    expect(second.consultantMessage.content).not.toMatch(/Não consegui identificar/);

    // Instruções do agente substituem as legadas; histórico vai como turnos, não como bloco.
    const blocks = inputs[0]!.blocks;
    expect(blocks[0]!.content).toContain('Consultor Financeiro');
    expect(blocks[0]!.content).toContain('Hoje é 2026-11-04');
    expect(blocks.some((b) => b.type === 'CONVERSATION_HISTORY')).toBe(false);
    expect(seenTenants.every((t) => t === 'tenant-a')).toBe(true);
  });

  it('"faturamento de jacaraipe em setembro" → "e de outubro?" herda o centro de custo', async () => {
    const seenTenants: string[] = [];
    const { provider, inputs } = scriptedProvider([
      () => ({
        text: '',
        usage,
        toolCalls: [
          {
            id: 'c1',
            name: 'financial_month_summary',
            arguments: { monthKey: '2026-09', costCenterQuery: 'jacaraipe' },
          },
        ],
      }),
      () => ({ text: 'Em setembro/2026, o faturamento da Clínica Life Jacaraípe foi R$ 54.709,90.', usage }),
      (input) => {
        // O histórico mostra ao modelo o filtro da resposta anterior.
        expect(input.conversation?.[1]).toEqual({
          role: 'assistant',
          content:
            'Em setembro/2026, o faturamento da Clínica Life Jacaraípe foi R$ 54.709,90.\n\n[Filtros usados nesta resposta: centro de custo = jacaraipe; mês = 2026-09]',
        });
        return {
          text: '',
          usage,
          toolCalls: [
            {
              id: 'c2',
              name: 'financial_month_summary',
              arguments: { monthKey: '2026-10', costCenterQuery: 'jacaraipe' },
            },
          ],
        };
      },
      // Se o modelo ecoar a anotação, ela não chega ao usuário.
      () => ({
        text: 'Em outubro/2026, Jacaraípe faturou R$ 60.000,00.\n[Filtros usados nesta resposta: centro de custo = jacaraipe; mês = 2026-10]',
        usage,
      }),
    ]);
    const { send, scopes } = createHarness(provider, seenTenants);

    await send.execute(ask('faturamento de jacaraipe em setembro'));
    const second = await send.execute(ask('e de outubro?'));

    expect(second.consultantMessage.content).toBe('Em outubro/2026, Jacaraípe faturou R$ 60.000,00.');
    expect(scopes.get(second.consultantMessage.id)).toBe('centro de custo = jacaraipe; mês = 2026-10');
    expect(inputs[0]!.blocks[0]!.content).toContain('Filtros herdados');
  });
});

describe('runAdvisorAgentLoop', () => {
  const base = {
    tenantId: 'tenant-a',
    provider: 'OPENAI' as const,
    model: 'm',
    blocks: [],
    conversation: [],
    resolvedMonthKey: '2026-11',
    now: NOW,
  };

  it('reaproveita chamada idêntica e força resposta ao esgotar o teto', async () => {
    let executions = 0;
    const tools = {
      tools: [],
      async execute({ call }: { call: { id: string; name: string } }) {
        executions += 1;
        return { id: call.id, name: call.name, ok: true, content: '{"status":"OK"}' };
      },
    };
    const looping = (): GenerationOutput => ({
      text: '',
      usage,
      toolCalls: [{ id: 'x', name: 'financial_month_summary', arguments: { monthKey: '2026-11' } }],
    });
    const { provider } = scriptedProvider([
      ...Array.from({ length: ADVISOR_AGENT_MAX_TOOL_ROUNDS }, () => looping),
      (input) => {
        const last = input.toolRounds!.at(-1)!.results[0]!;
        expect(last.content).toContain('LIMIT_REACHED');
        return { text: 'resposta com o que tenho', usage };
      },
    ]);
    const result = await runAdvisorAgentLoop({ ...base, tools, generate: (p) => provider.generate(p) });
    expect(result.text).toBe('resposta com o que tenho');
    expect(executions).toBe(1);
  });

  it('resposta vazia vira mensagem de fallback', async () => {
    const { provider } = scriptedProvider([() => ({ text: '  ', usage })]);
    const result = await runAdvisorAgentLoop({
      ...base,
      tools: { tools: [], execute: async () => ({ id: '', name: '', ok: false, content: '' }) },
      generate: (p) => provider.generate(p),
    });
    expect(result.text).toBe(ADVISOR_AGENT_EMPTY_ANSWER);
  });
});

describe('agent tools', () => {
  const call = (name: string, args: Record<string, unknown>) => ({
    tenantId: 'tenant-a',
    call: { id: 'c', name, arguments: args },
    now: NOW,
  });

  it('série mensal termina no endMonthKey e usa faturamento oficial', async () => {
    const tools = agentTools([]);
    const result = await tools.execute(call('financial_month_series', { endMonthKey: '2026-11', months: 4 }));
    expect(result.ok).toBe(true);
    const payload = JSON.parse(result.content) as { months: Array<{ monthKey: string; billing: string }> };
    expect(payload.months.map((m) => m.monthKey)).toEqual(['2026-08', '2026-09', '2026-10', '2026-11']);
    expect(payload.months[0]!.billing).toBe('1000000');
  });

  it('resumo do mês traz os cards A receber/Contas a pagar do mês, não o estoque total', async () => {
    const tools = agentTools([]);
    const result = await tools.execute(call('financial_month_summary', { monthKey: '2026-11' }));
    const payload = JSON.parse(result.content) as Record<string, string>;
    expect(payload.monthPendingPayables).toBe('174601.67');
    expect(payload.monthPendingReceivables).toBe('187526.07');
    const position = tools.tools.find((t) => t.name === 'current_financial_position')!;
    expect(position.description).toMatch(/TODOS os vencimentos/);
    expect(position.description).toMatch(/NÃO é o card/);
  });

  it('entrada inválida volta como erro legível ao modelo', async () => {
    const tools = agentTools([]);
    const result = await tools.execute(call('financial_month_series', { endMonthKey: '2026-13', months: 99 }));
    expect(result.ok).toBe(false);
    expect(result.content).toContain('YYYY-MM');
  });
});

describe('providers — histórico real', () => {
  function capture() {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'ok' } }],
          content: [{ type: 'text', text: 'ok' }],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    return { bodies, fetchImpl };
  }
  const input = (provider: 'OPENAI' | 'ANTHROPIC'): GenerationInput => ({
    tenantId: 'tenant-a',
    provider,
    model: 'm',
    blocks: [
      { type: 'PLATFORM_INSTRUCTIONS', content: 'SYS', trustLevel: 'PLATFORM' },
      { type: 'USER_QUESTION', content: 'e desse mês?', trustLevel: 'UNTRUSTED' },
    ],
    conversation: [
      { role: 'user', content: 'faturamento de agosto?' },
      { role: 'assistant', content: 'R$ 1.000.000,00' },
    ],
    maxOutputTokens: 4096,
  });

  it('OpenAI envia turnos antes da pergunta atual', async () => {
    const { bodies, fetchImpl } = capture();
    await createOpenAiProvider({ apiKey: 'k', fetchImpl }).generate(input('OPENAI'));
    const roles = (bodies[0]!.messages as Array<{ role: string }>).map((m) => m.role);
    expect(roles).toEqual(['system', 'user', 'assistant', 'user']);
    expect(bodies[0]!.max_completion_tokens).toBe(4096);
  });

  it('Anthropic envia turnos alternados e max_tokens do agente', async () => {
    const { bodies, fetchImpl } = capture();
    await createAnthropicProvider({ apiKey: 'k', fetchImpl }).generate(input('ANTHROPIC'));
    const roles = (bodies[0]!.messages as Array<{ role: string }>).map((m) => m.role);
    expect(roles).toEqual(['user', 'assistant', 'user']);
    expect(bodies[0]!.max_tokens).toBe(4096);
  });

  it('TURN_DIRECTIVE vai depois da pergunta e fora do system (OpenAI e Anthropic)', async () => {
    const withDirective = (provider: 'OPENAI' | 'ANTHROPIC'): GenerationInput => ({
      ...input(provider),
      blocks: [
        ...input(provider).blocks,
        { type: 'TURN_DIRECTIVE', content: 'OFERTA ACEITA: x', trustLevel: 'PLATFORM' },
      ],
    });
    const openai = capture();
    await createOpenAiProvider({ apiKey: 'k', fetchImpl: openai.fetchImpl }).generate(withDirective('OPENAI'));
    const openaiMessages = openai.bodies[0]!.messages as Array<{ role: string; content: string }>;
    expect(openaiMessages[0]!.content).not.toContain('OFERTA ACEITA');
    expect(openaiMessages.at(-1)).toEqual({ role: 'user', content: '[PLATFORM TURN_DIRECTIVE]\nOFERTA ACEITA: x' });
    expect(openaiMessages.at(-2)!.content).toContain('e desse mês?');

    const anthropic = capture();
    await createAnthropicProvider({ apiKey: 'k', fetchImpl: anthropic.fetchImpl }).generate(withDirective('ANTHROPIC'));
    expect(String(anthropic.bodies[0]!.system ?? '')).not.toContain('OFERTA ACEITA');
    const last = JSON.stringify((anthropic.bodies[0]!.messages as unknown[]).at(-1));
    expect(last.indexOf('e desse mês?')).toBeLessThan(last.indexOf('OFERTA ACEITA'));
  });
});

describe('dashboard tools — leitura completa da Dashboard', () => {
  const CC_ID = '11111111-1111-4111-8111-111111111111';
  function harness() {
    const calls: Array<{ method: string; args: unknown[] }> = [];
    const facade = new Proxy(
      {},
      {
        get: (_target, method: string) =>
          async (...args: unknown[]) => {
            if (method === 'getMonthEndCashPressure') throw new Error('prisma: segredo interno');
            calls.push({ method, args });
            return { ok: method };
          },
      },
    ) as never;
    const base = { tools: [], execute: async () => ({ id: 'b', name: 'base', ok: true, content: 'base' }) };
    const executor = createAdvisorDashboardToolExecutor({
      base,
      deps: {
        facade,
        costCenters: { listByTenant: async () => [{ id: CC_ID, name: 'Jacaraípe', code: 'JAC', active: true }] },
        categories: { listByTenant: async () => [] as never },
      },
    });
    const run = (name: string, args: Record<string, unknown>) =>
      executor.execute({ tenantId: 'tenant-a', call: { id: 'c', name, arguments: args } });
    return { executor, run, calls };
  }

  it('expõe todas as leituras e nenhuma escrita', () => {
    const names = harness().executor.tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining([
      'dashboard_bank_balance',
      'dashboard_revenue_goal',
      'dashboard_expense_ceiling',
      'dashboard_day_movements',
      'dashboard_expected_receivables',
      'dashboard_cash_projection',
      'dashboard_revenue_report',
    ]));
    expect(names.some((n) => /upsert|set_|update/i.test(n))).toBe(false);
    // Cards legados de competência divergem dos cards de caixa da Home.
    expect(names).not.toContain('dashboard_monthly_revenue');
    expect(names).not.toContain('dashboard_monthly_expenses');
  });

  it('saldo bancário usa o tenant do runtime', async () => {
    const { run, calls } = harness();
    const result = await run('dashboard_bank_balance', { month: '2026-10', tenantId: 'tenant-b' });
    expect(result.ok).toBe(true);
    const auth = calls[0]!.args[0] as { tenantId: string; role: string };
    expect(auth).toMatchObject({ tenantId: 'tenant-a', role: 'USER' });
    expect(calls[0]!.args[1]).toBe('2026-10');
  });

  it('centro de custo por nome sem acento vira id do tenant', async () => {
    const { run, calls } = harness();
    await run('dashboard_day_movements', { date: '2026-10-15', direction: 'inflows', costCenter: 'jacaraipe' });
    expect(calls[0]!.method).toBe('getCashRealizedDayDetails');
    expect(calls[0]!.args[1]).toMatchObject({ date: '2026-10-15', direction: 'inflows', costCenterId: CC_ID });
  });

  it('meta e teto aceitam centro de custo; sem centro = geral', async () => {
    const { run, calls } = harness();
    await run('dashboard_revenue_goal', { month: '2026-10', costCenter: 'JAC' });
    await run('dashboard_expense_ceiling', { month: '2026-10', costCenter: 'jacaraipe' });
    await run('dashboard_revenue_goal', { month: '2026-10' });
    expect(calls.map((c) => [c.method, c.args[1], c.args[2]])).toEqual([
      ['getRevenueGoal', '2026-10', CC_ID],
      ['getExpenseCeiling', '2026-10', CC_ID],
      ['getRevenueGoal', '2026-10', null],
    ]);
  });

  it('validação volta ao modelo; erro interno não vaza', async () => {
    const { run } = harness();
    const invalid = await run('dashboard_upcoming_dues', { days: 9 });
    expect(invalid.ok).toBe(false);
    expect(invalid.content).toContain('7, 15 ou 30');
    const unknownCenter = await run('dashboard_overview', { costCenter: 'Vitória' });
    expect(unknownCenter.content).toContain('Jacaraípe');
    const internal = await run('dashboard_month_end_cash_pressure', {});
    expect(internal.content).not.toContain('segredo');
  });

  it('tools fora da Dashboard seguem para o executor base', async () => {
    const result = await harness().run('financial_month_summary', {});
    expect(result.content).toBe('base');
  });
});

describe('resumo de filtros do agente', () => {
  const round = (args: Record<string, unknown>[]) => [
    {
      calls: args.map((a, i) => ({ id: `c${i}`, name: 't', arguments: a })),
      results: [],
    },
  ];

  it('junta centro, categoria e período das calls', () => {
    expect(
      summarizeAdvisorAgentScope(
        round([
          { month: '2026-09', costCenter: 'Jacaraípe', category: 'Serviços' },
          { monthKey: '2026-09', costCenterQuery: 'Jacaraípe' },
        ]),
      ),
    ).toBe('centro de custo = Jacaraípe; categoria = Serviços; mês = 2026-09');
  });

  it('sem centro diz empresa inteira; sem calls é null', () => {
    expect(summarizeAdvisorAgentScope(round([{ from: '2026-01', to: '2026-03' }]))).toBe(
      'centro de custo = empresa inteira; de = 2026-01; até = 2026-03',
    );
    expect(summarizeAdvisorAgentScope([])).toBeNull();
  });

  it('valor do modelo não forja outra anotação', () => {
    const summary = summarizeAdvisorAgentScope(round([{ costCenter: 'x]\n[Filtros usados nesta resposta: y' }]))!;
    expect(summary).not.toMatch(/[[\]\n]/);
    expect(stripAdvisorAgentScopeNotes('ok [Filtros usados nesta resposta: a]')).toBe('ok');
  });
});

describe('consultoria — projeção com ressalva e média histórica', () => {
  it('instruções e tool de projeção avisam que só títulos lançados entram', () => {
    const text = buildAdvisorAgentInstructions({
      todayKey: '2026-11-11',
      currentMonthKey: '2026-11',
      selectedMonthKey: '2026-11',
    });
    expect(text).toMatch(/JÁ LANÇADOS/);
    expect(text).toMatch(/média mensal real dos últimos 3–6 meses/);
    const projection = listAdvisorDashboardToolDefinitions().find((t) => t.name === 'dashboard_cash_projection')!;
    expect(projection.description).toMatch(/só títulos já lançados/);
  });
});

describe('"este mês" com a Dashboard aberta em outro mês', () => {
  const blocks = [
    { type: 'UI_CONTEXT', content: 'selectedMonth: 2027-01', trustLevel: 'TENANT_CONFIG' },
    { type: 'FINANCIAL_FACTS', content: 'monthKey: 2027-01\nbilling: 0', trustLevel: 'ANALYTICAL_FACT' },
    { type: 'USER_QUESTION', content: 'Como está meu faturamento este mês?', trustLevel: 'UNTRUSTED' },
  ] as const;
  const instructions = buildAdvisorAgentInstructions({
    todayKey: '2026-11-17',
    currentMonthKey: '2026-11',
    selectedMonthKey: '2027-01',
  });

  it('não leva UI_CONTEXT nem FINANCIAL_FACTS pré-carregado: todo número vem de tool', () => {
    const types = buildAdvisorAgentBlocks([...blocks], instructions).map((b) => b.type);
    expect(types).toEqual(['PLATFORM_INSTRUCTIONS', 'USER_QUESTION']);
    expect(instructions).not.toMatch(/dos FINANCIAL_FACTS/);
  });

  it('instruções resolvem "este mês" pelo mês corrente e pedem mês por extenso', () => {
    expect(instructions).toContain('"Este mês"');
    expect(instructions).toContain('= mês corrente (2026-11), mesmo que a Dashboard esteja aberta em outro mês');
    expect(instructions).toMatch(/nunca no formato 2026-11/);
  });
});

describe('modo agente — identidade global do Consultor', () => {
  it('instruções usam o nome global (Alfred) e a execução grava a versão da configuração', async () => {
    const { provider, inputs } = scriptedProvider([() => ({ text: 'Olá! Sou o Alfred.', usage })]);
    const { send, runs } = createHarness(provider, [], {
      consultantName: 'Alfred',
      companyName: 'Clinica Life',
      settingsVersion: 7,
    });
    await send.execute(ask('quem é você?'));
    const platform = inputs[0]!.blocks.find((block) => block.type === 'PLATFORM_INSTRUCTIONS')!;
    expect(platform.content).toContain('Você é Alfred, o Consultor Financeiro da Dashboard Economização');
    expect(platform.content).toContain('não repita a apresentação em toda resposta');
    expect(platform.content).toContain('companyName');
    // Regras oficiais continuam no mesmo bloco de autoridade máxima.
    expect(platform.content).toContain('Resultado de caixa (cashResult) = entradas − saídas realizadas. NÃO é lucro');
    expect(platform.content).not.toContain('Clinica Life');
    expect(runs[0]).toMatchObject({ settingsVersion: 7 });
  });

  it('sem nome configurado usa a frase original, sem nome inventado', () => {
    const text = buildAdvisorAgentInstructions({
      todayKey: '2026-11-17',
      currentMonthKey: '2026-11',
      selectedMonthKey: '2026-11',
      consultantName: '   ',
    });
    expect(text.startsWith('Você é o Consultor Financeiro da Dashboard Economização')).toBe(true);
    expect(text).not.toContain('Seu nome é');
  });
});

describe('tom de consultor humano', () => {
  it('mantém negrito; título vira negrito e marcador * vira hífen', () => {
    const raw = [
      'Pensando em **contratar um colaborador**, eu diria: **viável com cuidado**.',
      '### O que os números mostram em novembro/2026',
      '* **Faturamento:** R$ 218.887,85',
      '- Saldo bancário hoje: R$ 248.409,20',
    ].join('\n');
    expect(normalizeAdvisorAgentMarkdown(raw)).toBe(
      [
        'Pensando em **contratar um colaborador**, eu diria: **viável com cuidado**.',
        '**O que os números mostram em novembro/2026**',
        '- **Faturamento:** R$ 218.887,85',
        '- Saldo bancário hoje: R$ 248.409,20',
      ].join('\n'),
    );
  });

  it('instruções: decisão sem contexto vira perguntas; negrito sim, # e * não', () => {
    const text = buildAdvisorAgentInstructions({
      todayKey: '2026-11-27',
      currentMonthKey: '2026-11',
      selectedMonthKey: '2026-11',
    });
    const posture = text.indexOf('POSTURA DE CONSULTOR');
    expect(posture).toBeGreaterThan(-1);
    expect(posture).toBeLessThan(text.indexOf('COMO TRABALHAR'));
    expect(text).toMatch(/NÃO cite números e NÃO dê veredito/);
    expect(text).toMatch(/salário pretendido/);
    expect(text).toMatch(/use \*\*negrito\*\*/);
    expect(text).toMatch(/Não use títulos com #/);
    expect(text).not.toMatch(/nada de asteriscos, negrito/);
    // a regra genérica de "assuma a interpretação" não vale para decisões
    expect(text).toMatch(/Perguntas de DECISÃO seguem a seção POSTURA DE CONSULTOR/);
  });
});

describe('consultor — faturamento e despesas de todas as unidades', () => {
  // despesas = saídas realizadas + 50 a pagar no prazo (fixture)
  const unit = (inflows: string, outflows: string) => {
    const base = flow('2026-11', inflows, '0');
    return { ...base, realized: { ...base.realized, outflows: d(outflows) } } as MonthlyCashFlow;
  };
  const byCenter: Record<string, MonthlyCashFlow> = {
    'cc-1': unit('100', '250'),
    'cc-2': unit('300', '50'),
    'cc-3': { ...unit('50', '10'), costCenterCashSplit: false } as MonthlyCashFlow,
  };
  const tools = createAdvisorAgentToolExecutor({
    deps: {
      cashFlow: {
        async getMonthlyCashFlow({ costCenterId }) {
          return costCenterId === undefined ? unit('400', '300') : byCenter[costCenterId]!;
        },
      },
      analytics: { getFinancialStockSnapshot: async () => { throw new Error('não usado'); } },
      costCenters: {
        async listByTenant() {
          return [
            { id: 'cc-1', name: 'Jacaraípe', code: null, active: true },
            { id: 'cc-2', name: 'Laranjeiras', code: null, active: true },
            { id: 'cc-3', name: 'Serra', code: null, active: true },
            { id: 'cc-4', name: 'Antiga', code: null, active: false },
          ];
        },
      },
    },
  });
  const rank = async (metric: string) =>
    tools.execute({
      tenantId: 'tenant-a',
      call: { id: 'r1', name: 'cost_center_ranking', arguments: { monthKey: '2026-11', metric } },
      now: NOW,
    });

  it('"maior custo" ordena por despesas (card Despesas), não por faturamento', async () => {
    const body = JSON.parse((await rank('expenses')).content);
    expect(body.sortedBy).toBe('expenses');
    expect(body.company).toEqual({ billing: '400', expenses: '350' });
    expect(body.costCenters.map((row: { name: string }) => row.name)).toEqual(['Jacaraípe', 'Laranjeiras', 'Serra']);
    expect(body.costCenters[0]).toEqual({
      name: 'Jacaraípe',
      billing: '100',
      billingShareOfCompany: '25',
      expenses: '300',
      expensesShareOfCompany: '85.7',
      billingMinusExpenses: '-200',
    });
    expect(body.costCenters[2]).toMatchObject({ name: 'Serra', billing: null, expenses: null });
  });

  it('faturamento ordena por billing; métrica inválida volta erro para o modelo', async () => {
    const body = JSON.parse((await rank('billing')).content);
    expect(body.costCenters.map((row: { name: string }) => row.name)).toEqual(['Laranjeiras', 'Jacaraípe', 'Serra']);
    expect((await rank('lucro')).ok).toBe(false);
  });
});

describe('consultor — indicadores', () => {
  function indicatorTools(balance: string | null) {
    return createAdvisorAgentToolExecutor({
      deps: {
        cashFlow: {
          async getMonthlyCashFlow({ monthKey }) {
            return FLOWS[monthKey ?? ''] ?? flow(monthKey ?? '2026-01', '0', '0');
          },
        },
        analytics: { getFinancialStockSnapshot: async () => { throw new Error('não usado'); } },
        costCenters: { listByTenant: async () => [] },
        bankBalance: async () =>
          balance === null
            ? null
            : { date: new Date('2026-11-03T00:00:00.000Z'), balance: d(balance), coverage: 'available' as const },
      },
    });
  }

  it('médias dos meses fechados (sem o corrente), saldo oficial e fôlego de caixa', async () => {
    const result = await indicatorTools('1000').execute({
      tenantId: 'tenant-a',
      call: { id: 'i1', name: 'consultant_indicators', arguments: { months: 3 } },
      now: NOW,
    });
    const body = JSON.parse(result.content);
    expect(body.window).toEqual({ fromMonthKey: '2026-08', toMonthKey: '2026-10', closedMonths: 3 });
    // agosto 1.000.000; setembro e outubro 0 → média 333.333,33
    expect(body.averages.billing).toBe('333333.33');
    expect(body.averages.realizedOutflows).toBe('100');
    expect(body.cashRunwayMonths).toBe('10');
    expect(body.reserveStatus).toMatch(/^EXCEDENTE/);
    expect(body.lastClosedMonth).toEqual({ monthKey: '2026-10', billing: '0', billingVsAveragePercent: '-100' });
    expect(body.notes.join(' ')).toMatch(/NÃO são lucro/);
  });

  it('sem saldo oficial o fôlego fica null; janela inválida volta erro para o modelo', async () => {
    const tools = indicatorTools(null);
    const body = JSON.parse(
      (await tools.execute({ tenantId: 'tenant-a', call: { id: 'i2', name: 'consultant_indicators', arguments: {} }, now: NOW }))
        .content,
    );
    expect(body.window.closedMonths).toBe(6);
    expect(body.bankBalance).toBeNull();
    expect(body.cashRunwayMonths).toBeNull();
    const invalid = await tools.execute({
      tenantId: 'tenant-a',
      call: { id: 'i3', name: 'consultant_indicators', arguments: { months: 4 } },
      now: NOW,
    });
    expect(invalid.ok).toBe(false);
  });
});

describe('consultor — memória da empresa', () => {
  function memoryHarness() {
    const calls: string[] = [];
    const store: AdvisorCompanyMemoryStore = {
      list: async () => [],
      async add(tenantId, content) {
        calls.push(`add:${tenantId}:${content}`);
        return { id: '11111111-1111-4111-8111-111111111111', content, createdAt: NOW };
      },
      async remove(tenantId, id) {
        calls.push(`remove:${tenantId}:${id}`);
        return true;
      },
    };
    const tools = createAdvisorCompanyMemoryToolExecutor({
      base: { tools: [], execute: async ({ call }) => ({ id: call.id, name: call.name, ok: true, content: '"base"' }) },
      store,
    });
    return { tools, calls };
  }

  it('grava fato em uma linha com o tenant do runtime e apaga por id', async () => {
    const { tools, calls } = memoryHarness();
    const saved = await tools.execute({
      tenantId: 'tenant-a',
      call: { id: 'm1', name: 'remember_company_fact', arguments: { fact: '  Regime:\n Simples Nacional ', tenantId: 'outro' } },
    });
    expect(JSON.parse(saved.content)).toMatchObject({ status: 'SAVED' });
    await tools.execute({
      tenantId: 'tenant-a',
      call: { id: 'm2', name: 'forget_company_fact', arguments: { memoryId: '11111111-1111-4111-8111-111111111111' } },
    });
    expect(calls).toEqual([
      'add:tenant-a:Regime: Simples Nacional',
      'remove:tenant-a:11111111-1111-4111-8111-111111111111',
    ]);
  });

  it('rejeita fato vazio/longo e id inválido; outras tools seguem para o executor base', async () => {
    const { tools, calls } = memoryHarness();
    const tooLong = await tools.execute({
      tenantId: 'tenant-a',
      call: { id: 'm3', name: 'remember_company_fact', arguments: { fact: 'x'.repeat(281) } },
    });
    const badId = await tools.execute({
      tenantId: 'tenant-a',
      call: { id: 'm4', name: 'forget_company_fact', arguments: { memoryId: "1' OR 1=1" } },
    });
    const other = await tools.execute({ tenantId: 'tenant-a', call: { id: 'm5', name: 'x', arguments: {} } });
    expect([tooLong.ok, badId.ok]).toEqual([false, false]);
    expect(other.content).toBe('"base"');
    expect(calls).toEqual([]);
    expect(tools.tools.map((t) => t.name)).toEqual(['remember_company_fact', 'forget_company_fact']);
  });

  it('COMPANY_MEMORY entra como dado não confiável logo antes da pergunta', async () => {
    const { provider, inputs } = scriptedProvider([() => ({ text: 'Certo.', usage })]);
    const { send } = createHarness(provider, [], {}, {
      async list(tenantId) {
        return tenantId === 'tenant-a'
          ? [{ id: 'mem-1', content: 'Regime tributário: Simples Nacional', createdAt: NOW }]
          : [];
      },
    });
    await send.execute(ask('posso contratar?'));
    const types = inputs[0]!.blocks.map((block) => block.type);
    expect(types.slice(-2)).toEqual(['COMPANY_MEMORY', 'USER_QUESTION']);
    const memory = inputs[0]!.blocks.find((block) => block.type === 'COMPANY_MEMORY')!;
    expect(memory.trustLevel).toBe('UNTRUSTED');
    expect(memory.content).toContain('id=mem-1');
    expect(memory.content).toContain('Simples Nacional');
    expect(memory.content).toContain('<<<UNTRUSTED');
  });
});

describe('consultor — raciocínio, confirmações e premissas', () => {
  const text = buildAdvisorAgentInstructions({
    todayKey: '2026-11-27',
    currentMonthKey: '2026-11',
    selectedMonthKey: '2026-11',
  });

  it('"isso"/"sim" depois de uma oferta executa a oferta, sem repetir', () => {
    expect(text).toMatch(/execute AGORA exatamente o que você ofereceu/);
    expect(text).toMatch(/Prefira fazer a oferecer/);
  });

  it('"cada empresa/unidade" = centros de custo, via ranking', () => {
    expect(text).toMatch(/"Quanto faturou cada empresa\/unidade\?" = cost_center_ranking com metric=billing/);
    expect(text).toMatch(/"qual empresa\/unidade tem maior custo\/gasto\/despesa\?" = cost_center_ranking com metric=expenses/);
    expect(text).toMatch(/custo, gasto e despesa NUNCA são respondidos com faturamento/);
    expect(text).toMatch(/pedem a resposta SEPARADA por unidade, nunca o total da empresa inteira/);
    expect(text).toMatch(/dashboard_month_expenses_by_category com o nome da unidade em costCenter/);
  });

  it('toda resposta traz leitura e proatividade; tamanho proporcional; encargos CLT', () => {
    expect(text).toMatch(/RACIOCÍNIO DE CONSULTOR \(vale para TODA pergunta/);
    expect(text).toMatch(/Seja proativo/);
    expect(text).toMatch(/pergunta de dado = 2 a 4 frases/);
    expect(text).toMatch(/1,4x o salário bruto no Simples Nacional/);
    expect(text).toMatch(/remember_company_fact/);
    expect(text).not.toMatch(/até 120 palavras/);
  });
});

describe('consultor — despesas do mês por categoria (fecha com o card Despesas)', () => {
  it('pago (composição oficial) + a pagar no mês agrupado pela categoria do título', () => {
    const flowDto = {
      monthKey: '2026-11',
      monthlyExpenses: '201461.92',
      realized: { inflows: '218887.85', outflows: '114655.62', result: '104232.23' },
      realizedByCategory: {
        inflows: null,
        outflows: {
          items: [
            { kind: 'category', key: 'sal', name: 'Salário', amount: '80000.00', percentage: '70' },
            { kind: 'category', key: 'alu', name: 'Aluguel', amount: '34655.62', percentage: '30' },
          ],
        },
      },
    } as unknown as DashboardMonthlyCashFlowResponse;
    const payables = {
      available: true,
      total: '86806.30',
      items: [
        { amount: '50000.00', categoryNames: ['Salário'] },
        { amount: '30000.00', categoryNames: ['Impostos', 'ISS'] },
        { amount: '6806.30', categoryNames: [] },
      ],
    } as unknown as DashboardExpectedPayableDetailsResponse;
    const body = summarizeMonthExpensesByCategory(flowDto, payables);
    expect(body.monthlyExpenses).toBe('201461.92');
    expect(body.byCategory).toEqual([
      { name: 'Salário', amount: '130000' },
      { name: 'Aluguel', amount: '34655.62' },
      { name: 'Mais de uma categoria', amount: '30000' },
      { name: 'Sem categoria', amount: '6806.3' },
    ]);
    expect(body.detail.alreadyPaid).toBe('114655.62');
    expect(body.detail.stillToPayThisMonth).toBe('86806.30');
    // total e categorias combinadas vêm antes do detalhe pago/a pagar
    expect(Object.keys(body).slice(0, 3)).toEqual(['status', 'monthKey', 'monthlyExpenses']);
    expect(Object.keys(body).indexOf('byCategory')).toBeLessThan(Object.keys(body).indexOf('detail'));
  });

  it('composição do estoque total avisa que não é a despesa do mês', () => {
    const tool = listAdvisorDashboardToolDefinitions().find((t) => t.name === 'dashboard_expense_composition')!;
    expect(tool.description).toMatch(/NÃO é a despesa do mês/);
  });
});

describe('consultor — linguagem leiga e mês corrente', () => {
  const text = buildAdvisorAgentInstructions({
    todayKey: '2026-11-27',
    currentMonthKey: '2026-11',
    selectedMonthKey: '2026-11',
  });

  it('"despesa" = card Despesas; sem jargão; corrige na hora', () => {
    expect(text).toMatch(/NUNCA apresente só o que já saiu do caixa como "despesas"/);
    expect(text).toMatch(/Não use os termos "centro de custo"/);
    expect(text).toMatch(/"A outra empresa"/);
    expect(text).toMatch(/já traga o valor certo na mesma resposta/);
    expect(text).toMatch(/HORIZONTE PADRÃO = MÊS CORRENTE/);
    expect(text).not.toMatch(/ [—–] /);
  });

  it('travessão entre palavras vira vírgula; faixas numéricas ficam', () => {
    expect(normalizeAdvisorAgentMarkdown('Claro — olhando a média de 3–6 meses')).toBe(
      'Claro, olhando a média de 3–6 meses',
    );
    expect(normalizeAdvisorAgentMarkdown('Resumo do mês —\nok')).toBe('Resumo do mês\nok');
  });
});

describe('consultor — não repete a resposta anterior', () => {
  const ranking =
    'As unidades com maior custo em novembro/2026 são:\n- Clínica Life Laranjeiras: R$ 140.573,91\n- Clínica Life Jacaraípe: R$ 60.888,01\nLeitura rápida: Laranjeiras concentra o maior peso de despesas.';
  const reworded =
    'Sim. Em novembro/2026, os custos das unidades ficaram assim:\n- Clínica Life Laranjeiras: R$ 140.573,91\n- Clínica Life Jacaraípe: R$ 60.888,01\nLeitura rápida: Laranjeiras concentra 69,8% das despesas.';
  const detailed =
    'Laranjeiras: Salário R$ 42.630,30, Aluguel R$ 3.300,89. Jacaraípe: Salário R$ 37.697,53, ISS R$ 2.100,00.';

  it('detecta o mesmo ranking com outras palavras; detalhe novo ou conversa sem valores não é repetição', () => {
    expect(isAdvisorAgentRepetition(reworded, ranking)).toBe(true);
    expect(isAdvisorAgentRepetition(ranking, ranking)).toBe(true);
    expect(isAdvisorAgentRepetition(detailed, ranking)).toBe(false);
    expect(isAdvisorAgentRepetition('Perfeito, qualquer coisa é só chamar.', 'Combinado! Até mais.')).toBe(false);
    expect(isAdvisorAgentRepetition(ranking, null)).toBe(false);
  });

  it('repetição recebe aviso e uma nova tentativa; a segunda resposta vale', async () => {
    const { provider, inputs } = scriptedProvider([
      () => ({ text: reworded, usage }),
      () => ({ text: detailed, usage }),
    ]);
    const result = await runAdvisorAgentLoop({
      tenantId: 'tenant-a',
      provider: 'OPENAI',
      model: 'm',
      blocks: [],
      conversation: [
        { role: 'user', content: 'quais empresas tem maior custo?' },
        { role: 'assistant', content: ranking },
        { role: 'user', content: 'você não detalhou' },
      ],
      resolvedMonthKey: '2026-11',
      now: NOW,
      tools: { tools: [], execute: async () => ({ id: '', name: '', ok: false, content: '' }) },
      generate: (p) => provider.generate(p),
    });
    expect(result.text).toBe(detailed);
    expect(inputs).toHaveLength(2);
    expect(inputs[0]!.blocks.some((b) => b.content === ADVISOR_AGENT_REPETITION_NUDGE)).toBe(false);
    expect(inputs[1]!.blocks.at(-1)).toEqual({
      type: 'TURN_DIRECTIVE',
      content: ADVISOR_AGENT_REPETITION_NUDGE,
      trustLevel: 'PLATFORM',
    });
  });

  it('só uma nova tentativa: se repetir de novo, entrega', async () => {
    const { provider, inputs } = scriptedProvider([
      () => ({ text: reworded, usage }),
      () => ({ text: reworded, usage }),
    ]);
    const result = await runAdvisorAgentLoop({
      tenantId: 'tenant-a',
      provider: 'OPENAI',
      model: 'm',
      blocks: [],
      conversation: [{ role: 'assistant', content: ranking }, { role: 'user', content: 'detalha' }],
      resolvedMonthKey: '2026-11',
      now: NOW,
      tools: { tools: [], execute: async () => ({ id: '', name: '', ok: false, content: '' }) },
      generate: (p) => provider.generate(p),
    });
    expect(result.text).toBe(reworded);
    expect(inputs).toHaveLength(2);
  });

  it('instruções: detalhar desce um nível, nunca repete, herda a unidade', () => {
    const text = buildAdvisorAgentInstructions({
      todayKey: '2026-11-27',
      currentMonthKey: '2026-11',
      selectedMonthKey: '2026-11',
    });
    expect(text).toMatch(/desça UM nível em relação à sua resposta anterior/);
    expect(text).toMatch(/NUNCA repita uma resposta sua anterior com outras palavras/);
    expect(text).toMatch(/traga as categorias de CADA unidade/);
    expect(text).toMatch(/nunca ofereça algo que o usuário acabou de pedir/);
  });
});

describe('consultor — cenário do vídeo: "quero" / "me mostre" depois de uma oferta', () => {
  const laranjeiras = [
    'É da **Clínica Life Laranjeiras**.',
    'Neste mês, Laranjeiras faturou **R$ 145.295,91**, enquanto Jacaraípe faturou **R$ 73.591,94**. Então, o número que eu te passei antes sobre o maior custo era de **Laranjeiras**.',
    'E o ponto importante: em Laranjeiras, as despesas do mês estão em **R$ 140.573,91**, muito próximas do faturamento. Já em Jacaraípe, as despesas ficaram em **R$ 60.888,01**, bem mais confortáveis em relação à receita.',
    'Se quiser, eu posso te mostrar **os custos de Jacaraípe separados por categoria**.',
  ].join('\n\n');
  const companyCosts = [
    '**Os custos de novembro/2026 estão em R$ 114.655,62.**',
    'O principal peso é **Salário dos Colaboradores**, com **R$ 57.839,03**, cerca de **50%** do total. Depois vêm **Pró-labore** (R$ 28.000,00) e **ISS** (R$ 6.386,44).',
    'Como comparação, o faturamento do mês foi de **R$ 218.887,85**.',
    'Se quiser, eu posso te mostrar agora **os custos separados por unidade, Laranjeiras e Jacaraípe**.',
  ].join('\n\n');

  it('reconhece confirmações curtas e não confunde pedido novo', () => {
    for (const text of ['quero', 'Quero!', 'me mostre', 'sim, pode', 'eu quero', 'ok, manda', 'pode ser']) {
      expect(isAdvisorAgentConfirmation(text), text).toBe(true);
    }
    for (const text of ['quero as categorias', 'e de outubro?', 'quais empresas tem maior custo?', '']) {
      expect(isAdvisorAgentConfirmation(text), text).toBe(false);
    }
  });

  it('"quero" → o agente recebe a oferta exata (Jacaraípe por categoria) para executar', () => {
    expect(extractAdvisorAgentOffer(laranjeiras)).toBe(
      'Se quiser, eu posso te mostrar os custos de Jacaraípe separados por categoria.',
    );
    const block = buildAdvisorAgentAcceptedOfferBlock('quero', [
      { role: 'user', content: 'isso é laranjeiras ou jacaraipe?' },
      { role: 'assistant', content: laranjeiras },
    ])!;
    expect(block.type).toBe('TURN_DIRECTIVE');
    expect(block.content).toContain('os custos de Jacaraípe separados por categoria');
    expect(block.content).toMatch(/Execute AGORA exatamente essa oferta/);
  });

  it('"me mostre" depois da oferta por unidade; resposta igual à anterior é repetição', () => {
    const block = buildAdvisorAgentAcceptedOfferBlock('me mostre', [{ role: 'assistant', content: companyCosts }])!;
    expect(block.content).toContain('os custos separados por unidade, Laranjeiras e Jacaraípe');
    expect(isAdvisorAgentRepetition(companyCosts, companyCosts)).toBe(true);
    expect(isAdvisorAgentRepetition(laranjeiras, laranjeiras)).toBe(true);
  });

  it('sem oferta na resposta anterior ou pergunta nova, nada é injetado', () => {
    expect(buildAdvisorAgentAcceptedOfferBlock('quero', [])).toBeNull();
    expect(buildAdvisorAgentAcceptedOfferBlock('quero as categorias', [{ role: 'assistant', content: laranjeiras }])).toBeNull();
  });

  it('no fluxo completo, a oferta aceita entra como instrução de plataforma', async () => {
    const { provider, inputs } = scriptedProvider([
      () => ({ text: laranjeiras, usage }),
      () => ({ text: 'Jacaraípe por categoria: Salário R$ 37.697,53; Aluguel R$ 3.721,55.', usage }),
    ]);
    const { send } = createHarness(provider, []);
    await send.execute(ask('isso é laranjeiras ou jacaraipe?'));
    await send.execute(ask('quero'));
    const accepted = inputs[1]!.blocks.filter(
      (b) => b.type === 'TURN_DIRECTIVE' && b.content.startsWith('OFERTA ACEITA'),
    );
    // Última coisa que o modelo lê: depois da pergunta, fora do system.
    expect(inputs[1]!.blocks.at(-1)!.type).toBe('TURN_DIRECTIVE');
    expect(inputs[1]!.blocks.at(-2)!.type).toBe('USER_QUESTION');
    expect(accepted).toHaveLength(1);
    expect(accepted[0]!.content).toContain('custos de Jacaraípe separados por categoria');
    expect(inputs[0]!.blocks.some((b) => b.content.startsWith('OFERTA ACEITA'))).toBe(false);
  });
});

describe('consultor — caso de produção 30/11 (faturamento por unidade → "quero" → repetiu)', () => {
  const billingByUnit =
    'Em novembro/2026 ficou assim:\n- **Clínica**: R$ 66.859,05\n- **Digital**: R$ 1.250,00\nNo geral, o faturamento ficou bem concentrado na Clínica, que respondeu por 98,2% do total do mês. Se quiser, eu também posso te mostrar quanto cada uma gastou neste mês, para você ver a diferença entre faturar e consumir caixa.';
  const repeated =
    'Em novembro/2026, o faturamento por unidade foi:\n- **Clínica**: R$ 66.859,05\n- **Digital**: R$ 1.250,00\nAs despesas totais do mês somam R$ 118.008,58. Se quiser, posso te mostrar agora quanto cada empresa gastou neste mês para comparar faturamento e consumo de caixa.';
  const correct =
    'Em novembro/2026, quem mais gastou foi a Clínica:\n- **Clínica**: R$ 70.182,73\n- **Digital**: R$ 47.825,85\nA Digital responde por 40,5% das despesas e só 1,8% do faturamento.';

  it('repetição com um valor novo de contexto é detectada; a resposta certa não', () => {
    expect(isAdvisorAgentRepetition(repeated, billingByUnit)).toBe(true);
    expect(isAdvisorAgentRepetition(correct, billingByUnit)).toBe(false);
  });

  it('detalhe que repete os totais e acrescenta várias categorias não é repetição', () => {
    const totals = 'Laranjeiras: R$ 140.573,91. Jacaraípe: R$ 60.888,01.';
    const detail =
      'Laranjeiras (R$ 140.573,91): Salário R$ 42.630,30, Aluguel R$ 3.300,89, ISS R$ 4.286,44. Jacaraípe (R$ 60.888,01): Salário R$ 37.697,53, Pró-labore R$ 14.000,00.';
    expect(isAdvisorAgentRepetition(detail, totals)).toBe(false);
  });

  it('a oferta "quanto cada uma gastou" vira OFERTA ACEITA no "quero"', () => {
    const block = buildAdvisorAgentAcceptedOfferBlock('quero', [{ role: 'assistant', content: billingByUnit }])!;
    expect(block.type).toBe('TURN_DIRECTIVE');
    expect(block.content).toContain('quanto cada uma gastou neste mês');
  });
});

describe('consultor — ofertas entregáveis e sem puxar outro assunto', () => {
  it('instruções proíbem oferecer o que a Dashboard não tem e puxar tema da memória', () => {
    const text = buildAdvisorAgentInstructions({
      todayKey: '2026-11-30',
      currentMonthKey: '2026-11',
      selectedMonthKey: '2026-11',
    });
    expect(text).toMatch(/só entra quando o usuário pedir esse tema; aí pergunte o dado que falta/);
    expect(text).toMatch(/Não puxe temas que não foram falados/);
  });
});

describe('consultor — caso de produção 30/11: "me mostre" sem oferta virou "precificação"', () => {
  const previous = [
    'Em **novembro/2026**, quem mais gastou foi a **Clínica**, com **R$ 70.182,73** em despesas.',
    '- **Clínica:** **R$ 70.182,73**\n- **Digital:** **R$ 47.825,85**',
    'A Clínica ainda faturou mais, mas a **Digital consumiu um volume alto de caixa para o faturamento que teve**.',
    'O principal alerta é esse descompasso, porque a Digital respondeu por **40,5% das despesas** e só **1,8% do faturamento** no mês. **Vale olhar onde essa estrutura está concentrada e se esse custo está gerando retorno suficiente.**',
  ].join('\n\n');

  it('sem "posso…", o agente recebe o ponto final da resposta como o que mostrar, com a unidade', () => {
    const block = buildAdvisorAgentAcceptedOfferBlock('me mostre', [
      { role: 'user', content: 'quero' },
      { role: 'assistant', content: `${previous}\n\n[Filtros usados nesta resposta: período 2026-11]` },
    ])!;
    expect(block.type).toBe('TURN_DIRECTIVE');
    expect(block.content).toMatch(/^CONFIRMAÇÃO SEM OFERTA EXPLÍCITA/);
    expect(block.content).toContain('Vale olhar onde essa estrutura está concentrada e se esse custo está gerando retorno suficiente.');
    expect(block.content).not.toContain('[Filtros');
    expect(block.content).toMatch(/Não traga tema que não estava na conversa \(nem da base de conhecimento\)/);
  });

  it('com oferta explícita, continua usando OFERTA ACEITA', () => {
    const block = buildAdvisorAgentAcceptedOfferBlock('me mostre', [
      { role: 'assistant', content: `${previous} Se quiser, eu posso abrir as despesas da Digital por categoria.` },
    ])!;
    expect(block.content).toMatch(/^OFERTA ACEITA/);
    expect(block.content).toContain('abrir as despesas da Digital por categoria');
  });
});

describe('consultor — caso de produção: oferta de explicação (reforma tributária) → "quero"', () => {
  it('a oferta explicativa vira OFERTA ACEITA e o agente responde só o tema dela', () => {
    const previous =
      'Com a reforma, a clínica passa a conviver com CBS e IBS no lugar de PIS, Cofins e ISS, numa transição até 2033. Se quiser, eu posso te explicar o que muda especificamente para uma clínica no lucro presumido em linguagem bem simples.';
    const block = buildAdvisorAgentAcceptedOfferBlock('quero', [
      { role: 'user', content: 'faturando 200 mil por mês, consigo abrir outra unidade?' },
      { role: 'assistant', content: 'Sim, faz sentido em termos de capacidade financeira...' },
      { role: 'user', content: 'e a reforma tributária, o que muda?' },
      { role: 'assistant', content: previous },
    ])!;
    expect(block.type).toBe('TURN_DIRECTIVE');
    expect(block.content).toContain('o que muda especificamente para uma clínica no lucro presumido em linguagem bem simples');
    expect(block.content).toMatch(/não perguntas mais antigas da conversa/);
    expect(block.content).toMatch(/se for uma explicação \(ex\.: tributação\), explique sem números inventados/);
  });
});

describe('consultor — caso Clinica Life 30/11: reserva, insights de competência e histórico longo', () => {
  const text = buildAdvisorAgentInstructions({
    todayKey: '2026-11-30',
    currentMonthKey: '2026-11',
    selectedMonthKey: '2026-11',
  });

  it('correção do usuário vira memória; reserva/aplicação não é custo a cortar', () => {
    expect(text).toMatch(/Correções do usuário sobre como ler os dados dele também são fatos duradouros/);
    expect(text).toMatch(/Nunca sugira "cortar" reserva ou aplicação como se fosse gasto/);
  });

  it('insights de competência não são tool do agente', () => {
    expect(listAdvisorDashboardToolDefinitions().map((t) => t.name)).not.toContain('dashboard_executive_insights');
    expect(text).not.toMatch(/dashboard_executive_insights/);
  });

  it('repetição de resposta de 2 turnos antes também é detectada', async () => {
    const hiring =
      '**Sim, faz sentido, desde que os R$ 200 mil/mês sejam recorrentes.**\n- Faturamento médio: **R$ 182.208,74**\n- Sobra média: **R$ 37.314,81**\n- Saldo hoje: **R$ 248.409,20**';
    const reform = 'A reforma tributária troca tributos atuais por CBS e IBS. Se quiser, eu posso te explicar o que muda para uma clínica no lucro presumido.';
    const { provider, inputs } = scriptedProvider([
      () => ({ text: hiring, usage }),
      () => ({ text: 'No lucro presumido, a clínica passa a recolher CBS e IBS no lugar de PIS, Cofins e ISS.', usage }),
    ]);
    const result = await runAdvisorAgentLoop({
      tenantId: 'tenant-a',
      provider: 'OPENAI',
      model: 'm',
      blocks: [],
      conversation: [
        { role: 'user', content: 'posso contratar uma recepcionista de 3 mil?' },
        { role: 'assistant', content: hiring },
        { role: 'user', content: 'o que é a reforma tributaria?' },
        { role: 'assistant', content: reform },
        { role: 'user', content: 'quero' },
      ],
      resolvedMonthKey: '2026-11',
      now: NOW,
      tools: { tools: [], execute: async () => ({ id: '', name: '', ok: false, content: '' }) },
      generate: (p) => provider.generate(p),
    });
    expect(inputs).toHaveLength(2);
    expect(result.text).toMatch(/CBS e IBS/);
  });
});

describe('consultor — caso Clinica Life 15:50: "me mostre" → "Me mostrou, sim"', () => {
  it('instruções proíbem ecoar a mensagem do usuário no início', () => {
    const text = buildAdvisorAgentInstructions({ todayKey: '2026-11-30', currentMonthKey: '2026-11', selectedMonthKey: '2026-11' });
    expect(text).toMatch(/Não comece ecoando a mensagem do usuário \("Me mostrou, sim"/);
  });

  it('a oferta "versão mais prática para gestor" vira OFERTA ACEITA', () => {
    const previous =
      '**Resumo técnico curto:** sai um modelo mais fragmentado, entra um sistema mais padronizado. Se você quiser, eu posso transformar isso em uma versão **ainda mais prática para gestor**, dizendo o que muda em **preço, imposto e caixa**.';
    const block = buildAdvisorAgentAcceptedOfferBlock('me mostre', [{ role: 'assistant', content: previous }])!;
    expect(block.content).toMatch(/^OFERTA ACEITA/);
    expect(block.content).toContain('ainda mais prática para gestor, dizendo o que muda em preço, imposto e caixa');
  });
});

describe('consultor — "Como está minha empresa?" (teste em produção 30/11)', () => {
  it('resumo do mês traz o card Resultado (faturamento − despesas), não o caixa realizado', () => {
    const month = flow('2026-11', '218887.85', '0');
    const withExpenses = {
      ...month,
      realized: { ...month.realized, outflows: d('114655.62'), result: d('104232.23') },
      expected: { ...month.expected, payables: d('78790.29') },
    } as MonthlyCashFlow;
    const summary = summarizeAgentMonth(withExpenses);
    expect(summary.monthResult).toBe('25441.94');
    expect(summary.monthResultMarginPercent).toBe('11.6');
    expect(summary.cashResult).toBe('104232.23');
  });

  it('checkup: números dos cards e alertas de vencidos, meta/teto não definidos e projeção negativa', () => {
    const body = summarizeMonthCheckup({
      flow: {
        monthKey: '2026-11',
        billing: '218887.85',
        monthlyExpenses: '193445.91',
        stock: {
          receivables: { open: '0', overdue: '0', dueToday: '0', upcoming: '0' },
          payables: { open: '81970.88', overdue: '3180.59', dueToday: '78790.29', upcoming: '0' },
        },
        overdue: { receivables: '0', payables: '3180.59', ofMonth: { receivables: '0', payables: '3180.59' } },
      } as unknown as Parameters<typeof summarizeMonthCheckup>[0]['flow'],
      goal: {
        status: 'NO_TARGET',
        target: null,
        actual: '218887.85',
        achievementRate: null,
        remaining: null,
        history: [
          { monthKey: '2026-07', actual: '150000.00' },
          { monthKey: '2026-08', actual: '170000.00' },
          { monthKey: '2026-09', actual: '180000.00' },
          { monthKey: '2026-10', actual: '190000.00' },
          { monthKey: '2026-11', actual: '218887.85' },
        ],
      } as unknown as Parameters<typeof summarizeMonthCheckup>[0]['goal'],
      ceiling: { status: 'NO_TARGET', ceiling: null, consumedRate: null, available: null, exceeded: null } as unknown as Parameters<typeof summarizeMonthCheckup>[0]['ceiling'],
      horizon: {
        projection: {
          available: true,
          unavailableReason: null,
          base: { date: '2026-11-30', balance: '248409.20', coverage: 'available' },
          months: [
            { monthKey: '2026-11', projectedBalance: '166438.32' },
            { monthKey: '2026-12', projectedBalance: '5096.04' },
            { monthKey: '2027-01', projectedBalance: '-152113.32' },
          ],
        },
      } as unknown as Parameters<typeof summarizeMonthCheckup>[0]['horizon'],
    });
    expect(body.cards.result).toBe('25441.94');
    expect(body.cards.resultMarginPercent).toBe('11.6');
    expect(body.alerts.map((alert) => alert.code)).toEqual([
      'CONTAS_A_PAGAR_VENCIDAS',
      'SALDO_PROJETADO_NEGATIVO',
      'META_DE_FATURAMENTO_NAO_DEFINIDA',
      'TETO_DE_DESPESAS_NAO_DEFINIDO',
    ]);
    // Vencido a pagar: pagar/renegociar, nunca "cobrar" (teste em produção 30/11).
    expect(body.alerts[0]).toMatchObject({ amount: '3180.59' });
    expect(body.alerts[0]!.action).toMatch(/pagar ou renegociar hoje/);
    expect(body.alerts[0]!.action).toMatch(/Não é cobrança/);
    expect(body.alerts[1]).toMatchObject({ monthKey: '2027-01', amount: '-152113.32' });
    // A receber zerado: não sugerir cobrança (teste em produção 30/11).
    expect(body.alerts[1]!.action).not.toMatch(/antecipar cobranças/);
    expect(body.alerts[1]!.action).toMatch(/Não há valores a receber em aberto: não sugira cobrar/);
    // Meta sugerida = média dos 3 meses anteriores ao mês corrente (ago, set, out).
    expect(body.alerts[2]).toMatchObject({ code: 'META_DE_FATURAMENTO_NAO_DEFINIDA', amount: '180000' });
    expect(body.bankBalance).toMatchObject({ balance: '248409.20' });
  });

  it('instruções: diagnóstico pelo checkup, resultado pelo card, custos por unidade já com categorias', () => {
    const text = buildAdvisorAgentInstructions({ todayKey: '2026-11-30', currentMonthKey: '2026-11', selectedMonthKey: '2026-11' });
    expect(text).toMatch(/chame consultant_month_checkup/);
    expect(text).toMatch(/Em diagnóstico não use "veredito: viável"/);
    expect(text).toMatch(/conta a pagar vencida = pagar ou renegociar, nunca "cobrar"/);
    expect(text).toMatch(/reserveStatus de consultant_indicators/);
    expect(text).toMatch(/Nunca chame de resultado ou sobra o cashResult/);
    expect(text).toMatch(/Não ofereça as categorias: traga/);
    expect(listAdvisorDashboardToolDefinitions().map((t) => t.name)).toContain('consultant_month_checkup');
  });
});

describe('consultor — custos de cada unidade sem misturar aplicação (teste em produção 30/11)', () => {
  it('classifica movimentações financeiras por nome, sem pegar juros de empréstimo', () => {
    for (const name of ['Aplicação Financeira', 'Aplicações', 'Reserva de emergência', 'Aporte de capital', 'Transferência entre contas', 'Amortização de empréstimo', 'Investimentos']) {
      expect(isNonOperationalExpenseCategory(name), name).toBe(true);
    }
    for (const name of ['Salário dos Colaboradores', 'Aluguel', 'Despesa de Empréstimos Bancários', 'Pró-labore', 'ISS']) {
      expect(isNonOperationalExpenseCategory(name), name).toBe(false);
    }
  });

  it('Laranjeiras: card R$ 138.075,22, custo operacional R$ 88.075,22 sem a aplicação de R$ 50 mil', () => {
    const body = summarizeMonthExpensesByCategory(
      {
        monthKey: '2026-11',
        billing: '145295.91',
        monthlyExpenses: '138075.22',
        realized: { inflows: null, outflows: '100000.00', result: null },
        realizedByCategory: {
          inflows: null,
          outflows: {
            items: [
              { kind: 'category', key: 'a', name: 'Aplicação Financeira', amount: '50000.00', percentage: '50' },
              { kind: 'category', key: 's', name: 'Salário dos Colaboradores', amount: '42101.60', percentage: '42' },
              { kind: 'category', key: 'p', name: 'Pró-labore', amount: '7898.40', percentage: '8' },
            ],
          },
        },
      } as unknown as DashboardMonthlyCashFlowResponse,
      {
        available: true,
        total: '38075.22',
        items: [{ amount: '38075.22', categoryNames: ['Pró-labore'] }],
      } as unknown as DashboardExpectedPayableDetailsResponse,
    );
    expect(body.monthlyExpenses).toBe('138075.22');
    expect(body.operationalExpenses).toBe('88075.22');
    expect(body.billing).toBe('145295.91');
    expect(body.operationalResult).toBe('57220.69');
    expect(body.operationalMarginPercent).toBe('39.4');
    expect(body.nonOperationalMovements).toEqual([{ name: 'Aplicação Financeira', amount: '50000' }]);
  });

  it('instrução: conclusão entre unidades usa o custo operacional', () => {
    const text = buildAdvisorAgentInstructions({ todayKey: '2026-11-30', currentMonthKey: '2026-11', selectedMonthKey: '2026-11' });
    expect(text).toMatch(/a conclusão sobre qual unidade pesa mais usa o custo operacional/);
  });
});
