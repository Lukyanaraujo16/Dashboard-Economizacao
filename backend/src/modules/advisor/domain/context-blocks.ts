import type { AdvisorCurrentSnapshotFacts } from './advisor-current-snapshot-facts.js';

/**
 * Contrato neutro do Context Builder (F13.2).
 * Nenhum tipo OpenAI/Anthropic. Adapters (F13.3) convertem estes blocos.
 */

export const ADVISOR_CONTEXT_BLOCK_TYPES = [
  'PLATFORM_INSTRUCTIONS',
  'TENANT_PROFILE',
  'UI_CONTEXT',
  'ADMIN_CONTEXT',
  'TENANT_KNOWLEDGE',
  'DOCUMENT_KNOWLEDGE',
  'COMPANY_MEMORY',
  'FINANCIAL_FACTS',
  'ANALYTICAL_FACTS',
  'PRESENTED_INSIGHT_FACTS',
  'CONVERSATION_HISTORY',
  'USER_QUESTION',
  /**
   * Orientação da plataforma para ESTE turno (oferta aceita, aviso de repetição). Vai como mensagem
   * logo após a pergunta, não no system: no fim de ~10k chars de regras o modelo a ignorava.
   */
  'TURN_DIRECTIVE',
] as const;

export type AdvisorContextBlockType = (typeof ADVISOR_CONTEXT_BLOCK_TYPES)[number];

export const ADVISOR_CONTEXT_TRUST_LEVELS = [
  'PLATFORM',
  'TENANT_CONFIG',
  'UNTRUSTED',
  'ANALYTICAL_FACT',
] as const;

export type AdvisorContextTrustLevel = (typeof ADVISOR_CONTEXT_TRUST_LEVELS)[number];

export type AdvisorContextBlockSource = {
  readonly kind: string;
  readonly monthKey?: string;
  readonly comparisonMonthKey?: string;
  readonly service?: string;
};

export type AdvisorContextBlock = {
  readonly type: AdvisorContextBlockType;
  readonly content: string;
  readonly trustLevel: AdvisorContextTrustLevel;
  readonly source?: AdvisorContextBlockSource;
};

export type AdvisorBuiltContext = {
  readonly tenantId: string;
  readonly monthKey: string;
  readonly comparisonMonthKey?: string;
  readonly blocks: readonly AdvisorContextBlock[];
  readonly currentSnapshot?: AdvisorCurrentSnapshotFacts | null;
  /** Orçamento usado na montagem (anexos posteriores, como DOCUMENT_KNOWLEDGE, reaplicam o mesmo). */
  readonly charBudget?: number;
};

/** Default técnico do histórico enviado ao provider. Persistência pode ser maior. */
export const ADVISOR_HISTORY_MESSAGE_LIMIT = 10;

/** Orçamento simples de caracteres (sem tokenizer de vendor). Pipeline legado. */
export const ADVISOR_CONTEXT_CHAR_BUDGET = 24_000;

/**
 * Modo agente: o histórico vai como turnos e os dados vêm por tool, mas as instruções (~18k) somadas
 * ao conhecimento do tenant passavam de 24k e o TENANT_KNOWLEDGE era cortado quase todo.
 */
export const ADVISOR_AGENT_CONTEXT_CHAR_BUDGET = 80_000;

/**
 * Ordem de preservação (primeiro = mais protegido).
 * Truncamento aplica a ordem inversa: DOCUMENT_KNOWLEDGE é o mais sacrificável.
 */
export const ADVISOR_CONTEXT_PRESERVATION_ORDER = [
  'PLATFORM_INSTRUCTIONS',
  'USER_QUESTION',
  'FINANCIAL_FACTS',
  'ANALYTICAL_FACTS',
  'PRESENTED_INSIGHT_FACTS',
  'TENANT_PROFILE',
  'UI_CONTEXT',
  'ADMIN_CONTEXT',
  'CONVERSATION_HISTORY',
  'TENANT_KNOWLEDGE',
  'DOCUMENT_KNOWLEDGE',
] as const satisfies readonly AdvisorContextBlockType[];

/**
 * Contexto interpretativo da UI (não é filtro obrigatório automático).
 * Precedência: pergunta explícita > conversa factual válida > UI_CONTEXT > CURRENT.
 */
export function formatAdvisorUiContextBlock(input: {
  readonly selectedMonth: string;
}): string {
  return [
    'UI_CONTEXT é contexto interpretativo. Não é automaticamente um filtro obrigatório.',
    `selectedMonth / referenceMonthKey: ${input.selectedMonth}`,
    'Precedência de período: (1) explícito na pergunta do usuário; (2) contexto conversacional factual válido, quando aplicável; (3) UI_CONTEXT; (4) política CURRENT do sistema.',
    'Se o usuário pedir um mês diferente do selectedMonth da UI, o mês da pergunta vence.',
  ].join('\n');
}
