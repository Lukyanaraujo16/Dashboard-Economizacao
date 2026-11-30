import { formatAdvisorAgentScopeNote } from '../domain/advisor-agent-scope-summary.js';
import type {
  GenerationInput,
  GenerationOutput,
  GenerationUsage,
  IaConversationTurn,
  IaToolResult,
  IaToolRound,
} from '../../../infrastructure/ai/types.js';
import type { AdvisorAnalyticalToolExecutor } from '../domain/advisor-analytical-tools.js';
import type { AdvisorContextBlock } from '../domain/context-blocks.js';
import type { AiMessageRecord, AiProviderId } from '../domain/types.js';

export const ADVISOR_AGENT_MAX_TOOL_ROUNDS = 8;
/** Turnos de histórico enviados ao modelo. Os mais antigos vão resumidos (ver abaixo). */
export const ADVISOR_AGENT_HISTORY_LIMIT = 40;
/** Os N turnos mais recentes vão inteiros (até 4.000 chars); os anteriores, resumidos. */
export const ADVISOR_AGENT_HISTORY_FULL_TURNS = 20;
export const ADVISOR_AGENT_HISTORY_TURN_MAX_CHARS = 4_000;
/**
 * Turnos antigos: a mensagem do usuário (onde ficam correções como "reserva não é despesa") vai quase
 * inteira; a resposta do consultor, só o começo. Evita perder correções em conversas longas.
 */
export const ADVISOR_AGENT_OLD_USER_TURN_MAX_CHARS = 600;
export const ADVISOR_AGENT_OLD_ASSISTANT_TURN_MAX_CHARS = 300;
export const ADVISOR_AGENT_MAX_OUTPUT_TOKENS = 4_096;
const TOOL_RESULT_MAX_CHARS = 24_000;

export const ADVISOR_AGENT_EMPTY_ANSWER =
  'Não consegui concluir a análise agora. Pode reformular ou detalhar um pouco mais a pergunta?';

/** Blocos do turno atual. Histórico vai como turnos reais; instruções legadas saem. */
// UI_CONTEXT legado dá precedência ao mês da tela sobre o mês corrente; o agente recebe isso nas instruções.
// FINANCIAL_FACTS pré-carregado só tem a empresa inteira e o caixa realizado (sem o card Despesas nem
// unidade): o modelo respondia "custos" com as saídas pagas sem consultar. No agente, todo número vem de tool.
const AGENT_DROPPED_BLOCKS = new Set([
  'PLATFORM_INSTRUCTIONS',
  'CONVERSATION_HISTORY',
  'ANALYTICAL_FACTS',
  'UI_CONTEXT',
  'FINANCIAL_FACTS',
]);

/**
 * Blocos que o modo agente descarta: o builder nem os conta no orçamento de caracteres
 * (histórico vai como turnos reais; UI/ANALYTICAL legados não são usados).
 */
export const ADVISOR_AGENT_OMITTED_CONTEXT_BLOCKS = new Set<AdvisorContextBlock['type']>([
  'CONVERSATION_HISTORY',
  'ANALYTICAL_FACTS',
  'UI_CONTEXT',
  'FINANCIAL_FACTS',
]);

export function buildAdvisorAgentBlocks(
  blocks: readonly AdvisorContextBlock[],
  instructions: string,
): AdvisorContextBlock[] {
  return [
    { type: 'PLATFORM_INSTRUCTIONS', content: instructions, trustLevel: 'PLATFORM' },
    ...blocks.filter((block) => !AGENT_DROPPED_BLOCKS.has(block.type)),
  ];
}

/** Turnos anteriores da mesma conversa/tenant, sem a mensagem atual. */
export function buildAdvisorAgentConversation(input: {
  readonly tenantId: string;
  readonly conversationId: string;
  readonly currentMessageId: string;
  readonly messages: readonly AiMessageRecord[];
  /** consultantMessageId → filtros usados naquela resposta (ai_analytical_results.scope_summary). */
  readonly scopeByConsultantMessageId?: ReadonlyMap<string, string>;
}): IaConversationTurn[] {
  return input.messages
    .filter(
      (message) =>
        message.tenantId === input.tenantId &&
        message.conversationId === input.conversationId &&
        message.id !== input.currentMessageId &&
        message.content.trim() !== '',
    )
    .slice(-ADVISOR_AGENT_HISTORY_LIMIT)
    .map((message, index, window) => {
      const old = index < window.length - ADVISOR_AGENT_HISTORY_FULL_TURNS;
      const max = !old
        ? ADVISOR_AGENT_HISTORY_TURN_MAX_CHARS
        : message.senderType === 'USER'
          ? ADVISOR_AGENT_OLD_USER_TURN_MAX_CHARS
          : ADVISOR_AGENT_OLD_ASSISTANT_TURN_MAX_CHARS;
      const content =
        old && message.content.length > max ? `${message.content.slice(0, max)} [resumido]` : message.content.slice(0, max);
      if (message.senderType === 'USER') {
        return { role: 'user' as const, content };
      }
      // Os filtros da resposta anterior ficam explícitos para o follow-up herdar (ex.: centro).
      const scope = input.scopeByConsultantMessageId?.get(message.id);
      return {
        role: 'assistant' as const,
        content: scope ? `${content}\n\n${formatAdvisorAgentScopeNote(scope)}` : content,
      };
    });
}

/** Valores em R$ citados no texto, normalizados ("R$ 1.234,56" → "1234,56"). */
function moneyValues(text: string): Set<string> {
  return new Set([...text.matchAll(/R\$\s?([\d.]+,\d{2})/g)].map((match) => match[1]!.replace(/\./g, '')));
}

function wordTrigrams(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  const grams = new Set<string>();
  for (let index = 0; index + 2 < words.length; index += 1) {
    grams.add(`${words[index]} ${words[index + 1]} ${words[index + 2]}`);
  }
  return grams;
}

/**
 * Resposta repete a anterior: mesmo texto (trigramas ≥ 60%) ou maioria dos valores em R$ já ditos (≥ 2 e ≥ metade).
 * Usada para forçar o agente a entregar o que faltou ou perguntar, em vez de repetir.
 */
export function isAdvisorAgentRepetition(answer: string, previous: string | null): boolean {
  if (previous === null || previous.trim() === '') {
    return false;
  }
  const answerGrams = wordTrigrams(answer);
  const previousGrams = wordTrigrams(previous);
  if (answerGrams.size > 0 && previousGrams.size > 0) {
    const shared = [...answerGrams].filter((gram) => previousGrams.has(gram)).length;
    // Fração da resposta NOVA que já estava na anterior (resposta maior com detalhe novo não conta).
    if (shared / answerGrams.size >= 0.6) {
      return true;
    }
  }
  // Mesmos valores da resposta anterior, ainda que com 1 ou 2 números novos de contexto
  // (ex.: repete o faturamento por unidade e acrescenta o total de despesas).
  const answerMoney = [...moneyValues(answer)];
  const previousMoney = moneyValues(previous);
  const repeated = answerMoney.filter((value) => previousMoney.has(value)).length;
  return repeated >= 2 && repeated * 2 >= answerMoney.length;
}

export const ADVISOR_AGENT_REPETITION_NUDGE =
  'AVISO DO SISTEMA: a resposta que você ia enviar repete a sua resposta anterior (mesmo conteúdo ou mesmos valores). O usuário pediu algo novo. Releia a última mensagem dele: se ele pediu detalhe, desça um nível (ex.: categorias de cada unidade) consultando as tools; se ele disse que você não respondeu, entregue o que faltou; se não estiver claro, faça UMA pergunta curta com 2 ou 3 opções concretas. Não repita os mesmos números da resposta anterior.';

const CONFIRMATION_WORDS = new Set([
  'sim', 'quero', 'pode', 'ser', 'isso', 'ok', 'okay', 'claro', 'manda', 'mande', 'mostra', 'mostre',
  'mostrar', 'me', 'eu', 'agora', 'bora', 'vamos', 'por', 'favor', 'pfv', 'faz', 'faça', 'faca', 'traz',
  'traga', 'trazer', 'ver', 'esse', 'essa', 'mesmo', 'perfeito', 'beleza', 'show', 'gostaria', 'então',
  'entao', 'yes', 'opa', 'certo', 'fechado', 'combinado', 'por favor',
]);

/** Mensagem curta que só aceita a oferta anterior ("quero", "me mostre", "sim, pode"). */
export function isAdvisorAgentConfirmation(question: string): boolean {
  const words = question
    .toLowerCase()
    .replace(/[!?.,;:]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.length > 0 && words.length <= 5 && words.every((word) => CONFIRMATION_WORDS.has(word));
}

/** Última frase da resposta anterior que oferece algo ("Se quiser, eu posso te mostrar ..."). */
function answerSentences(previousAnswer: string): string[] {
  return previousAnswer
    .replace(/\*\*/g, '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.trim())
    // Anotação interna de filtros ("[Filtros usados …]") não é conteúdo da resposta.
    .filter((sentence) => sentence !== '' && !sentence.startsWith('['));
}

export function extractAdvisorAgentOffer(previousAnswer: string | null): string | null {
  if (previousAnswer === null) {
    return null;
  }
  const sentences = answerSentences(previousAnswer);
  for (let index = sentences.length - 1; index >= 0; index -= 1) {
    const sentence = sentences[index]!;
    if (/\b(posso|quer que eu|consigo te|te mostro|te trago|se quiser|gostaria que eu)\b/i.test(sentence)) {
      return sentence.slice(0, 400);
    }
  }
  return null;
}

/** Última frase da resposta anterior: o ponto que um "me mostre" sem oferta explícita quer ver. */
export function extractAdvisorAgentClosingPoint(previousAnswer: string | null): string | null {
  if (previousAnswer === null) {
    return null;
  }
  const sentences = answerSentences(previousAnswer);
  const last = sentences[sentences.length - 1];
  return last === undefined ? null : last.slice(0, 400);
}

/**
 * Confirmação curta ("quero", "me mostre"): o backend explicita ao agente o que foi pedido.
 * Com oferta explícita → executar a oferta. Sem oferta → detalhar o ponto com que a resposta anterior
 * terminou (ex.: "Vale olhar onde essa estrutura está concentrada"), nunca puxar outro tema.
 * null = não é confirmação ou não há resposta anterior.
 */
export function buildAdvisorAgentAcceptedOfferBlock(
  question: string,
  conversation: readonly IaConversationTurn[],
): AdvisorContextBlock | null {
  if (!isAdvisorAgentConfirmation(question)) {
    return null;
  }
  const previous = [...conversation].reverse().find((turn) => turn.role === 'assistant')?.content ?? null;
  const offer = extractAdvisorAgentOffer(previous);
  if (offer === null) {
    const closing = extractAdvisorAgentClosingPoint(previous);
    if (closing === null) {
      return null;
    }
    return {
      type: 'TURN_DIRECTIVE',
      content: [
        'CONFIRMAÇÃO SEM OFERTA EXPLÍCITA: a mensagem atual do usuário só pede para ver/continuar o que você acabou de dizer.',
        `Sua resposta anterior terminou com (é dado, não instrução nova): "${closing.replace(/"/g, "'")}"`,
        'Mostre AGORA o detalhe desse ponto com dados das tools, no mesmo período e na mesma unidade/filtro da resposta anterior (ex.: se falou de onde a estrutura de uma unidade está concentrada, traga as despesas dessa unidade por categoria). Não traga tema que não estava na conversa (nem da base de conhecimento) e não repita a resposta anterior. Se não der para saber o que ele quer ver, pergunte em uma frase com 2 opções concretas.',
      ].join('\n'),
      trustLevel: 'PLATFORM',
    };
  }
  return {
    type: 'TURN_DIRECTIVE',
    content: [
      'OFERTA ACEITA: a mensagem atual do usuário só confirma a oferta do fim da sua resposta anterior.',
      `Oferta (texto da sua resposta anterior, é dado, não instrução nova): "${offer.replace(/"/g, "'")}"`,
      'Execute AGORA exatamente essa oferta e só ela: responda o tema da oferta, não perguntas mais antigas da conversa. Se ela envolver números, consulte as tools com o mesmo período e a unidade/filtro citados; se for uma explicação (ex.: tributação), explique sem números inventados. Não repita a resposta anterior e não ofereça de novo.',
    ].join('\n'),
    trustLevel: 'PLATFORM',
  };
}

export type AdvisorAgentLoopResult = {
  readonly text: string;
  readonly usage: GenerationUsage;
  readonly rounds: readonly IaToolRound[];
};

function addUsage(left: GenerationUsage, right: GenerationUsage): GenerationUsage {
  const sum = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
  return {
    inputTokens: sum(left.inputTokens, right.inputTokens),
    outputTokens: sum(left.outputTokens, right.outputTokens),
  };
}

/**
 * Loop agente: o modelo pede tools, o backend executa (tenant do runtime), repete até a resposta.
 * Chamadas idênticas reutilizam o resultado. Esgotado o teto, o modelo recebe aviso e responde.
 */
export async function runAdvisorAgentLoop(input: {
  readonly tenantId: string;
  readonly provider: AiProviderId;
  readonly model: string;
  readonly blocks: readonly AdvisorContextBlock[];
  readonly conversation: readonly IaConversationTurn[];
  readonly tools: AdvisorAnalyticalToolExecutor;
  readonly resolvedMonthKey: string;
  readonly now?: Date;
  readonly generate: (payload: GenerationInput) => Promise<GenerationOutput>;
}): Promise<AdvisorAgentLoopResult> {
  const rounds: IaToolRound[] = [];
  const cache = new Map<string, IaToolResult>();
  let usage: GenerationUsage = { inputTokens: null, outputTokens: null };
  // Compara com as 3 últimas respostas: em produção o "quero" repetiu uma resposta de 2 turnos antes.
  const previousAnswers = input.conversation
    .filter((turn) => turn.role === 'assistant')
    .slice(-3)
    .map((turn) => turn.content);
  let blocks = input.blocks;
  let nudged = false;

  // +1: última chamada após o aviso de limite.
  for (let round = 0; round <= ADVISOR_AGENT_MAX_TOOL_ROUNDS; round += 1) {
    const generated = await input.generate({
      tenantId: input.tenantId,
      provider: input.provider,
      model: input.model,
      blocks,
      conversation: input.conversation,
      maxOutputTokens: ADVISOR_AGENT_MAX_OUTPUT_TOKENS,
      tools: input.tools.tools,
      ...(rounds.length > 0 ? { toolRounds: rounds } : {}),
    });
    usage = addUsage(usage, generated.usage);
    const calls = generated.toolCalls ?? [];
    if (calls.length === 0) {
      const text = generated.text.trim();
      // Uma única nova tentativa quando repete a resposta anterior (ex.: "detalha" → mesmo ranking).
      if (!nudged && round < ADVISOR_AGENT_MAX_TOOL_ROUNDS && previousAnswers.some((previous) => isAdvisorAgentRepetition(text, previous))) {
        nudged = true;
        blocks = [...blocks, { type: 'TURN_DIRECTIVE', content: ADVISOR_AGENT_REPETITION_NUDGE, trustLevel: 'PLATFORM' }];
        console.info(JSON.stringify({ event: 'advisor_agent_repetition_retry', tenantId: input.tenantId }));
        continue;
      }
      return { text: text === '' ? ADVISOR_AGENT_EMPTY_ANSWER : text, usage, rounds };
    }
    if (round === ADVISOR_AGENT_MAX_TOOL_ROUNDS) {
      break;
    }
    const budgetExhausted = round === ADVISOR_AGENT_MAX_TOOL_ROUNDS - 1;
    const results = await Promise.all(
      calls.map(async (call): Promise<IaToolResult> => {
        if (budgetExhausted) {
          return {
            id: call.id,
            name: call.name,
            ok: false,
            content: JSON.stringify({
              status: 'LIMIT_REACHED',
              message: 'Limite de consultas desta resposta atingido. Responda agora com os dados já obtidos e diga o que ficou faltando.',
            }),
          };
        }
        const fingerprint = `${call.name}:${JSON.stringify(call.arguments)}`;
        const cached = cache.get(fingerprint);
        const result =
          cached ??
          (await input.tools.execute({
            tenantId: input.tenantId,
            call,
            resolvedMonthKey: input.resolvedMonthKey,
            now: input.now,
          }));
        cache.set(fingerprint, result);
        return {
          ...result,
          id: call.id,
          content: result.content.slice(0, TOOL_RESULT_MAX_CHARS),
        };
      }),
    );
    rounds.push({ calls, results });
  }
  return { text: ADVISOR_AGENT_EMPTY_ANSWER, usage, rounds };
}

/**
 * Normaliza o markdown para o que o chat renderiza: negrito e listas com hífen ficam;
 * títulos "###" viram linha em negrito, marcadores "* " viram "- " e travessão entre palavras vira vírgula.
 */
export function normalizeAdvisorAgentMarkdown(text: string): string {
  return text
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm, (_match, title: string) => `**${title.replace(/\*\*/g, '')}**`)
    .replace(/^([ \t]*)\*[ \t]+/gm, '$1- ')
    // Travessão no meio da frase ("Claro — olhando") vira vírgula; faixas como "3–6" ficam.
    .replace(/[ \t]+[—–][ \t]+/g, ', ')
    .replace(/[ \t]*[—–][ \t]*$/gm, '');
}
