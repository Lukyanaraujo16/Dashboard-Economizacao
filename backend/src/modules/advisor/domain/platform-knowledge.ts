import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type {
  AdvisorAnalyticalToolDefinition,
  AdvisorAnalyticalToolExecutor,
  AdvisorAnalyticalToolResult,
} from './advisor-analytical-tools.js';

/**
 * Base de conhecimento universal do Consultor (ADR-053 §12): o mesmo documento para todas as empresas,
 * versionado no repositório (docs/consultor). O agente recebe só o índice e consulta a seção pelo tema,
 * em vez de receber o documento inteiro no contexto.
 */
export const CONSULT_KNOWLEDGE_BASE_TOOL_NAME = 'consult_knowledge_base';
export const PLATFORM_KNOWLEDGE_MAX_SECTIONS = 2;
const SECTION_MAX_CHARS = 9_000;

/** src/… e dist/… ficam no mesmo nível em backend/: 5 níveis acima é a raiz do repositório. */
export const PLATFORM_KNOWLEDGE_DEFAULT_PATH = fileURLToPath(
  new URL('../../../../../docs/consultor/base-conhecimento-consultor-empresarial.md', import.meta.url),
);

export type PlatformKnowledgeSection = {
  readonly number: number;
  readonly title: string;
  readonly body: string;
};

/** Seções de nível "## N. Título"; subseções (###) ficam dentro do corpo da seção. */
export function parsePlatformKnowledge(markdown: string): PlatformKnowledgeSection[] {
  const sections: PlatformKnowledgeSection[] = [];
  const heading = /^## (\d+)\.\s+(.+)$/gm;
  const matches = [...markdown.matchAll(heading)];
  matches.forEach((match, index) => {
    const start = match.index! + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1]!.index! : markdown.length;
    sections.push({ number: Number(match[1]), title: match[2]!.trim(), body: markdown.slice(start, end).trim() });
  });
  return sections;
}

function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
}

const STOPWORDS = new Set([
  'que', 'para', 'com', 'uma', 'como', 'qual', 'quais', 'sobre', 'pelo', 'pela', 'dos', 'das', 'nos', 'nas',
  'meu', 'minha', 'isso', 'esse', 'essa', 'tem', 'ter', 'ser', 'mais', 'menos', 'regra', 'empresa',
]);

function terms(query: string): string[] {
  return [...new Set(fold(query).split(/[^a-z0-9]+/).filter((word) => word.length >= 3 && !STOPWORDS.has(word)))];
}

/** Ranking lexical: termo no título vale mais que no corpo; o radical cobre plural/flexão. */
export function searchPlatformKnowledge(
  sections: readonly PlatformKnowledgeSection[],
  query: string,
): PlatformKnowledgeSection[] {
  const wanted = terms(query);
  if (wanted.length === 0) {
    return [];
  }
  const scored = sections.map((section) => {
    const title = fold(section.title);
    const body = fold(section.body);
    let score = 0;
    for (const term of wanted) {
      // Radical: corta só o final (plural/flexão). Corte fixo em 5 confundia "dividendos" com "dívidas".
      const stem = term.slice(0, Math.max(5, term.length - 3));
      if (title.includes(stem)) score += 5;
      const hits = body.split(stem).length - 1;
      score += Math.min(hits, 5);
    }
    return { section, score };
  });
  return scored
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, PLATFORM_KNOWLEDGE_MAX_SECTIONS)
    .map((item) => item.section);
}

export function formatPlatformKnowledgeIndex(sections: readonly PlatformKnowledgeSection[]): string {
  return sections.map((section) => `${section.number}. ${section.title}`).join('; ');
}

let cached: { readonly path: string; readonly sections: PlatformKnowledgeSection[] } | null = null;

/** Lê e cacheia o documento. Ausente/ilegível = [] (o agente segue sem a base, com aviso no log). */
export function loadPlatformKnowledge(path: string = PLATFORM_KNOWLEDGE_DEFAULT_PATH): PlatformKnowledgeSection[] {
  if (cached?.path === path) {
    return cached.sections;
  }
  try {
    const sections = parsePlatformKnowledge(readFileSync(path, 'utf8'));
    cached = { path, sections };
    return sections;
  } catch {
    console.warn(JSON.stringify({ event: 'advisor_platform_knowledge_unavailable' }));
    cached = { path, sections: [] };
    return [];
  }
}

function result(id: string, name: string, ok: boolean, payload: unknown): AdvisorAnalyticalToolResult {
  return { id, name, ok, content: JSON.stringify(payload), resultCardinality: ok ? 1 : 0 };
}

export function platformKnowledgeToolDefinition(
  sections: readonly PlatformKnowledgeSection[],
): AdvisorAnalyticalToolDefinition {
  return {
    name: CONSULT_KNOWLEDGE_BASE_TOOL_NAME,
    description: `Base de conhecimento oficial do consultor (método, alertas, decisões, reserva, retirada dos sócios, dívidas, metas, impostos e reforma tributária/dividendos). Consulte ANTES de responder sobre método, regras ou tributação; ela prevalece sobre o seu conhecimento geral. Passe section (número) ou query (tema). Seções: ${formatPlatformKnowledgeIndex(sections)}.`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        section: { type: 'integer', minimum: 1, description: 'Número da seção do índice.' },
        query: { type: 'string', description: 'Tema em poucas palavras (ex.: "dividendos 50 mil").' },
      },
    },
  };
}

/** Executor com a tool da base universal; demais chamadas seguem para o executor base. */
export function createPlatformKnowledgeToolExecutor(input: {
  readonly base: AdvisorAnalyticalToolExecutor;
  readonly sections: readonly PlatformKnowledgeSection[];
}): AdvisorAnalyticalToolExecutor {
  if (input.sections.length === 0) {
    return input.base;
  }
  return {
    tools: [...input.base.tools, platformKnowledgeToolDefinition(input.sections)],
    async execute(request) {
      const { call } = request;
      if (call.name !== CONSULT_KNOWLEDGE_BASE_TOOL_NAME) {
        return input.base.execute(request);
      }
      const sectionNumber = call.arguments.section;
      const query = typeof call.arguments.query === 'string' ? call.arguments.query.slice(0, 200) : '';
      const found =
        typeof sectionNumber === 'number'
          ? input.sections.filter((section) => section.number === sectionNumber)
          : searchPlatformKnowledge(input.sections, query);
      if (found.length === 0) {
        return result(call.id, call.name, false, {
          status: 'NOT_FOUND',
          message: 'Nenhuma seção encontrada. Use section com um número do índice.',
          index: formatPlatformKnowledgeIndex(input.sections),
        });
      }
      return result(call.id, call.name, true, {
        status: 'OK',
        sections: found.map((section) => ({
          section: section.number,
          title: section.title,
          content: section.body.slice(0, SECTION_MAX_CHARS),
        })),
      });
    },
  };
}
