import {
  ADVISOR_CONTEXT_CHAR_BUDGET,
  ADVISOR_CONTEXT_PRESERVATION_ORDER,
  type AdvisorContextBlock,
  type AdvisorContextBlockType,
} from './context-blocks.js';
import { delimitUntrustedContent, truncateDelimitedUntrustedContent } from './untrusted-content.js';

const NEVER_TRUNCATE = new Set<AdvisorContextBlockType>([
  'PLATFORM_INSTRUCTIONS',
  'USER_QUESTION',
  'FINANCIAL_FACTS',
  'ANALYTICAL_FACTS',
  'PRESENTED_INSIGHT_FACTS',
]);

export type AdvisorContextBlockDraft = AdvisorContextBlock & {
  readonly inner?: string;
};

function contentLength(blocks: readonly AdvisorContextBlock[]): number {
  return blocks.reduce((sum, block) => sum + block.content.length, 0);
}

function truncateDraft(draft: AdvisorContextBlockDraft, maxLength: number): AdvisorContextBlockDraft {
  if (NEVER_TRUNCATE.has(draft.type) || draft.content.length <= maxLength) {
    return draft;
  }

  if (draft.inner !== undefined) {
    const content = truncateDelimitedUntrustedContent(draft.type, draft.inner, maxLength);
    return { ...draft, content };
  }

  if (maxLength <= 0) {
    return { ...draft, content: '' };
  }

  return {
    ...draft,
    content: draft.content.slice(0, maxLength),
  };
}

/**
 * Se a soma de `content` exceder o orçamento, trunca na ordem inversa de preservação.
 * Nunca altera PLATFORM_INSTRUCTIONS, USER_QUESTION, FINANCIAL_FACTS, ANALYTICAL_FACTS nem PRESENTED_INSIGHT_FACTS.
 */
export function applyAdvisorContextCharBudget(
  drafts: readonly AdvisorContextBlockDraft[],
): AdvisorContextBlock[] {
  const next = [...drafts];
  let total = contentLength(next);
  if (total <= ADVISOR_CONTEXT_CHAR_BUDGET) {
    return toBlocks(next);
  }

  const totalBefore = total;
  const truncated: Array<{ type: AdvisorContextBlockType; before: number; after: number }> = [];
  const truncationOrder = [...ADVISOR_CONTEXT_PRESERVATION_ORDER].reverse();
  for (const type of truncationOrder) {
    if (total <= ADVISOR_CONTEXT_CHAR_BUDGET) {
      break;
    }
    if (NEVER_TRUNCATE.has(type)) {
      continue;
    }
    const index = next.findIndex((block) => block.type === type);
    if (index < 0) {
      continue;
    }
    const current = next[index]!;
    const overflow = total - ADVISOR_CONTEXT_CHAR_BUDGET;
    const maxLength = Math.max(0, current.content.length - overflow);
    const truncatedDraft = truncateDraft(current, maxLength);
    total = total - current.content.length + truncatedDraft.content.length;
    if (truncatedDraft.content.length < current.content.length) {
      truncated.push({
        type,
        before: current.content.length,
        after: truncatedDraft.content.length,
      });
    }
    next[index] = truncatedDraft;
  }

  // Corte nunca é silencioso: só tipos e tamanhos (sem conteúdo, sem tenant).
  console.info(
    JSON.stringify({
      event: 'advisor_context_budget_truncated',
      budget: ADVISOR_CONTEXT_CHAR_BUDGET,
      totalBefore,
      totalAfter: total,
      truncated,
    }),
  );

  return toBlocks(next);
}

function toBlocks(drafts: readonly AdvisorContextBlockDraft[]): AdvisorContextBlock[] {
  return drafts.map((draft) => ({
    type: draft.type,
    content: draft.content,
    trustLevel: draft.trustLevel,
    ...(draft.source === undefined ? {} : { source: draft.source }),
  }));
}

export function wrapUntrusted(type: string, inner: string): { content: string; inner: string } {
  return { inner, content: delimitUntrustedContent(type, inner) };
}
