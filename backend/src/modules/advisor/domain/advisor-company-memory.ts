import { delimitUntrustedContent } from './untrusted-content.js';
import type { AdvisorContextBlock } from './context-blocks.js';
import type {
  AdvisorAnalyticalToolDefinition,
  AdvisorAnalyticalToolExecutor,
  AdvisorAnalyticalToolResult,
} from './advisor-analytical-tools.js';

/**
 * Memória do Consultor (ADR-053): fatos duradouros que o usuário contou sobre a empresa.
 * Gravada pelo modelo via tool; tenant sempre do runtime; entra no contexto como dado não confiável.
 */
export const ADVISOR_COMPANY_MEMORY_MAX_FACTS = 40;
export const ADVISOR_COMPANY_MEMORY_MAX_CHARS = 280;
export const REMEMBER_COMPANY_FACT_TOOL_NAME = 'remember_company_fact';
export const FORGET_COMPANY_FACT_TOOL_NAME = 'forget_company_fact';

export type AdvisorCompanyMemoryRecord = {
  readonly id: string;
  readonly content: string;
  readonly createdAt: Date;
};

export type AdvisorCompanyMemoryStore = {
  list(tenantId: string): Promise<readonly AdvisorCompanyMemoryRecord[]>;
  add(tenantId: string, content: string): Promise<AdvisorCompanyMemoryRecord>;
  remove(tenantId: string, id: string): Promise<boolean>;
};

export const ADVISOR_COMPANY_MEMORY_TOOLS: readonly AdvisorAnalyticalToolDefinition[] = [
  {
    name: REMEMBER_COMPANY_FACT_TOOL_NAME,
    description:
      'Grava um fato duradouro que o usuário contou sobre a empresa, seus objetivos ou como ler os dados dele (ex.: "Regime tributário: Simples Nacional", "Tem 12 funcionários CLT", "Quer abrir uma segunda unidade em 2027", "Aplicação Financeira é reserva de emergência, não despesa operacional"). Uma frase curta. Não grave valores do financeiro (eles vêm das tools), perguntas nem dados pessoais sensíveis.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['fact'],
      properties: {
        fact: { type: 'string', maxLength: ADVISOR_COMPANY_MEMORY_MAX_CHARS },
      },
    },
  },
  {
    name: FORGET_COMPANY_FACT_TOOL_NAME,
    description: 'Apaga um fato da memória da empresa pelo id mostrado em COMPANY_MEMORY (quando o usuário corrigir ou pedir para esquecer).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['memoryId'],
      properties: { memoryId: { type: 'string' } },
    },
  },
];

/** Uma linha, sem caracteres de controle, dentro do teto. null = inválido. */
export function normalizeCompanyFact(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const text = raw.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim();
  return text.length < 3 || text.length > ADVISOR_COMPANY_MEMORY_MAX_CHARS ? null : text;
}

export function formatCompanyMemoryBlock(records: readonly AdvisorCompanyMemoryRecord[]): AdvisorContextBlock {
  const body =
    records.length === 0
      ? 'ABSENT'
      : records
          .map((record) => `- id=${record.id} (${record.createdAt.toISOString().slice(0, 10)}): ${record.content}`)
          .join('\n');
  return {
    type: 'COMPANY_MEMORY',
    content: delimitUntrustedContent('COMPANY_MEMORY', body),
    trustLevel: 'UNTRUSTED',
  };
}

function result(id: string, name: string, ok: boolean, payload: unknown): AdvisorAnalyticalToolResult {
  return { id, name, ok, content: JSON.stringify(payload), resultCardinality: ok ? 1 : 0 };
}

/** Executor com as tools de memória; demais chamadas seguem para o executor base. */
export function createAdvisorCompanyMemoryToolExecutor(input: {
  readonly base: AdvisorAnalyticalToolExecutor;
  readonly store: AdvisorCompanyMemoryStore;
}): AdvisorAnalyticalToolExecutor {
  return {
    tools: [...input.base.tools, ...ADVISOR_COMPANY_MEMORY_TOOLS],
    async execute(request) {
      const { call } = request;
      if (call.name !== REMEMBER_COMPANY_FACT_TOOL_NAME && call.name !== FORGET_COMPANY_FACT_TOOL_NAME) {
        return input.base.execute(request);
      }
      const tenantId = request.tenantId.trim();
      if (tenantId === '') {
        return result(call.id, call.name, false, { status: 'UNAVAILABLE', message: 'Tenant ausente no runtime.' });
      }
      try {
        if (call.name === REMEMBER_COMPANY_FACT_TOOL_NAME) {
          const fact = normalizeCompanyFact(call.arguments.fact);
          if (fact === null) {
            return result(call.id, call.name, false, {
              status: 'INVALID',
              message: `fact deve ter entre 3 e ${ADVISOR_COMPANY_MEMORY_MAX_CHARS} caracteres.`,
            });
          }
          const saved = await input.store.add(tenantId, fact);
          return result(call.id, call.name, true, { status: 'SAVED', memoryId: saved.id });
        }
        const memoryId = call.arguments.memoryId;
        if (typeof memoryId !== 'string' || !/^[0-9a-f-]{36}$/i.test(memoryId.trim())) {
          return result(call.id, call.name, false, { status: 'INVALID', message: 'memoryId inválido.' });
        }
        const removed = await input.store.remove(tenantId, memoryId.trim());
        return result(call.id, call.name, removed, { status: removed ? 'DELETED' : 'NOT_FOUND' });
      } catch {
        console.warn(JSON.stringify({ event: 'advisor_company_memory_failed', tenantId, toolName: call.name }));
        return result(call.id, call.name, false, {
          status: 'UNAVAILABLE',
          message: 'Não consegui acessar a memória agora.',
        });
      }
    },
  };
}
