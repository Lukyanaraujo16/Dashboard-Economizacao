/**
 * ADR-053 §12 — base de conhecimento universal do Consultor (docs/consultor), consultada por tool.
 */
import { describe, expect, it } from 'vitest';

import { buildAdvisorAgentInstructions } from '../src/modules/advisor/domain/advisor-agent-instructions.js';
import { applyAdvisorContextCharBudget } from '../src/modules/advisor/domain/context-char-budget.js';
import {
  ADVISOR_AGENT_CONTEXT_CHAR_BUDGET,
  ADVISOR_CONTEXT_CHAR_BUDGET,
} from '../src/modules/advisor/domain/context-blocks.js';
import {
  CONSULT_KNOWLEDGE_BASE_TOOL_NAME,
  createPlatformKnowledgeToolExecutor,
  loadPlatformKnowledge,
  parsePlatformKnowledge,
  searchPlatformKnowledge,
} from '../src/modules/advisor/domain/platform-knowledge.js';

const base = {
  tools: [],
  execute: async ({ call }: { call: { id: string; name: string } }) => ({
    id: call.id,
    name: call.name,
    ok: true,
    content: '"base"',
  }),
};

describe('base universal do consultor', () => {
  const sections = loadPlatformKnowledge();

  it('o documento versionado carrega as 17 seções (inclui precificação do PDF em blocos)', () => {
    expect(sections.map((section) => section.number)).toEqual(Array.from({ length: 17 }, (_, i) => i + 1));
    expect(sections[15]!.title).toMatch(/Reforma tributária: distribuição de lucros e dividendos/);
    expect(sections[16]!.title).toBe('Precificação');
  });

  it('precificação leva à seção 17; navegação da dash e rotina de alertas estão na base', () => {
    expect(searchPlatformKnowledge(sections, 'quanto devo cobrar pelo serviço')[0]!.number).toBe(17);
    expect(sections.find((s) => s.number === 4)!.body).toMatch(/Onde buscar os dados \(navegação da dash\)/);
    expect(sections.find((s) => s.number === 8)!.body).toMatch(/Rotina obrigatória em toda análise/);
  });

  it('dividendos e reforma tributária levam à seção 16, com a regra dos R$ 50 mil', () => {
    for (const query of ['se a cliente tirar 100k da empresa. ela vai pagar imposto sobre o dividendo?', 'dividendos são isentos de imposto de renda?', 'carga tributária nos dividendos', 'reforma tributária lucro presumido']) {
      const found = searchPlatformKnowledge(sections, query);
      expect(found[0]!.number, query).toBe(16);
    }
    const dividends = sections.find((section) => section.number === 16)!.body;
    expect(dividends).toMatch(/mais de R\$ 50 mil de lucros ou dividendos no mesmo mês/);
    expect(dividends).toMatch(/Lei 15\.270\/2025/);
  });

  it('retirada dos sócios e contratação vão às seções de método', () => {
    expect(searchPlatformKnowledge(sections, 'quanto posso retirar sócio')[0]!.number).toBe(5);
    expect(searchPlatformKnowledge(sections, 'contratar funcionário')[0]!.number).toBe(10);
    expect(searchPlatformKnowledge(sections, '')).toEqual([]);
  });

  it('tool: índice na descrição, busca por tema ou número; outras tools seguem para o executor base', async () => {
    const tools = createPlatformKnowledgeToolExecutor({ base, sections });
    const definition = tools.tools.find((tool) => tool.name === CONSULT_KNOWLEDGE_BASE_TOOL_NAME)!;
    expect(definition.description).toContain('16. Reforma tributária: distribuição de lucros e dividendos');

    const byQuery = await tools.execute({
      tenantId: 't',
      call: { id: 'k1', name: CONSULT_KNOWLEDGE_BASE_TOOL_NAME, arguments: { query: 'dividendos' } },
    });
    expect(JSON.parse(byQuery.content).sections[0]).toMatchObject({ section: 16 });

    const bySection = await tools.execute({
      tenantId: 't',
      call: { id: 'k2', name: CONSULT_KNOWLEDGE_BASE_TOOL_NAME, arguments: { section: 5 } },
    });
    expect(JSON.parse(bySection.content).sections).toHaveLength(1);

    const missing = await tools.execute({
      tenantId: 't',
      call: { id: 'k3', name: CONSULT_KNOWLEDGE_BASE_TOOL_NAME, arguments: { query: 'xyzw' } },
    });
    expect(missing.ok).toBe(false);
    expect(JSON.parse(missing.content).index).toContain('1. Escopo e premissas');

    const other = await tools.execute({ tenantId: 't', call: { id: 'x', name: 'outra', arguments: {} } });
    expect(other.content).toBe('"base"');
  });

  it('sem documento a tool não é publicada', () => {
    expect(createPlatformKnowledgeToolExecutor({ base, sections: [] })).toBe(base);
    expect(loadPlatformKnowledge('/caminho/que/nao/existe.md')).toEqual([]);
    expect(parsePlatformKnowledge('sem seções')).toEqual([]);
  });

  it('instruções: imposto em caso concreto responde como consultor (valor, caminho que evita, pergunta, contador)', () => {
    const text = buildAdvisorAgentInstructions({ todayKey: '2026-11-30', currentMonthKey: '2026-11', selectedMonthKey: '2026-11' });
    expect(text).toMatch(/não diga "a regra que eu tenho aqui", "minha base"/);
    expect(text).toMatch(/dividir a retirada em meses de até R\$ 50 mil por sócio, sem retenção/);
    expect(text).toMatch(/faça isso como UMA pergunta ao cliente, não como ressalva solta/);
    // a base sustenta o caminho prático e a pergunta sobre lucros antigos
    const dividends = sections.find((section) => section.number === 16)!.body;
    expect(dividends).toMatch(/Distribuir de forma recorrente, respeitando o limite mensal/);
    expect(dividends).toMatch(/A IA pergunta se existe essa aprovação/);
  });

  it('instruções: impostos só pela base, nunca de memória', () => {
    const text = buildAdvisorAgentInstructions({ todayKey: '2026-11-30', currentMonthKey: '2026-11', selectedMonthKey: '2026-11' });
    expect(text).toMatch(/Impostos e legislação: responda SOMENTE com o que está na base/);
    expect(text).toMatch(/Nunca afirme de memória que algo é isento ou tributado/);
    expect(text).toMatch(/prevalece sobre o seu conhecimento geral e sobre TENANT_KNOWLEDGE/);
  });

  it('orçamento do agente comporta o conhecimento do tenant que o legado cortava', () => {
    const knowledge = 'k'.repeat(40_000);
    const drafts = [
      { type: 'PLATFORM_INSTRUCTIONS' as const, content: 'p'.repeat(18_000), trustLevel: 'PLATFORM' as const },
      { type: 'TENANT_KNOWLEDGE' as const, content: knowledge, trustLevel: 'UNTRUSTED' as const },
    ];
    const legacy = applyAdvisorContextCharBudget(drafts);
    const agent = applyAdvisorContextCharBudget(drafts, ADVISOR_AGENT_CONTEXT_CHAR_BUDGET);
    expect(legacy.find((b) => b.type === 'TENANT_KNOWLEDGE')!.content.length).toBeLessThan(ADVISOR_CONTEXT_CHAR_BUDGET);
    expect(agent.find((b) => b.type === 'TENANT_KNOWLEDGE')!.content).toBe(knowledge);
  });
});
