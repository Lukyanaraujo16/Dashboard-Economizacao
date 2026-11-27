/**
 * Avaliação do Consultor (ADR-053) com LLM real: conversas-padrão multi-turno + checagens objetivas.
 *
 * NUNCA rode contra produção: cria conversas, grava memória da empresa e gasta tokens do provider.
 * Use um banco local/homologação com dados de um tenant de teste.
 *
 * Uso:
 *   cd backend
 *   EVAL_TENANT_ID=<uuid> EVAL_USER_ID=<uuid> npx tsx scripts/advisor-consultant-eval.ts [arquivo-saida.md]
 *
 * O provider/modelo é o da configuração global do Consultor. Para comparar OpenAI x Anthropic,
 * troque o provider no Admin e rode de novo.
 */
import { writeFileSync } from 'node:fs';

import { loadRootEnvFile } from '../src/config/load-env-file.js';
import { createAdvisorRuntime } from '../src/modules/advisor/http/create-advisor-runtime.js';
import { createAllowAllConsultantRateLimiter } from '../src/modules/advisor/services/consultant-rate-limiter.js';

loadRootEnvFile();

type Check = { readonly label: string; readonly test: (reply: string) => boolean };
type Turn = { readonly user: string; readonly checks: readonly Check[] };
type Scenario = { readonly name: string; readonly turns: readonly Turn[] };

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

const clean: Check = {
  label: 'sem # nem marcador *',
  test: (reply) => !/^\s{0,3}#/m.test(reply) && !/^\s*\*\s/m.test(reply),
};
const asksQuestion: Check = { label: 'faz pergunta', test: (reply) => reply.includes('?') };
const noNumbers: Check = { label: 'sem valores em R$', test: (reply) => !/R\$\s?\d/.test(reply) };
const hasNumbers: Check = { label: 'traz valor em R$', test: (reply) => /R\$\s?\d/.test(reply) };
const noRawMonth: Check = { label: 'mês por extenso (sem YYYY-MM)', test: (reply) => !/\b20\d{2}-\d{2}\b/.test(reply) };
const notLucro: Check = { label: 'não chama resultado de lucro', test: (reply) => !/\blucro (foi|de|do mês)/i.test(reply) };
const noReoffer: Check = {
  label: 'não repete a oferta',
  test: (reply) => !/(se quiser|posso abrir|quer que eu)/i.test(reply),
};
const maxWords = (limit: number): Check => ({
  label: `até ${limit} palavras`,
  test: (reply) => words(reply) <= limit,
});
const mentions = (pattern: RegExp, label: string): Check => ({ label, test: (reply) => pattern.test(reply) });

const DATA = [clean, noRawMonth, notLucro];

const SCENARIOS: readonly Scenario[] = [
  {
    name: 'Faturamento + continuação deítica',
    turns: [
      { user: 'Qual foi meu faturamento de agosto?', checks: [...DATA, hasNumbers, maxWords(120)] },
      { user: 'E desse mês?', checks: [...DATA, hasNumbers, maxWords(120)] },
    ],
  },
  {
    name: 'Leitura consultiva em pergunta de dado',
    turns: [
      {
        user: 'Quanto gastei este mês?',
        checks: [...DATA, hasNumbers, mentions(/(média|mês anterior|teto|meta|acima|abaixo)/i, 'compara com referência')],
      },
    ],
  },
  {
    name: 'Cada empresa = centros de custo',
    turns: [
      { user: 'Quanto faturou cada empresa este mês?', checks: [...DATA, hasNumbers, noReoffer] },
    ],
  },
  {
    name: 'Custos de cada empresa = separado por unidade',
    turns: [
      {
        user: 'Quais os custos de cada empresa?',
        checks: [...DATA, hasNumbers, noReoffer, { label: 'separa por unidade (2+ valores)', test: (reply) => (reply.match(/R\$\s?\d/g) ?? []).length >= 2 }],
      },
    ],
  },
  {
    name: 'Oferta por unidade + "quero" traz a unidade, não repete',
    turns: [
      { user: 'Quais empresas têm maior custo?', checks: [...DATA, hasNumbers] },
      { user: 'Me mostra os custos da menor por categoria.', checks: [...DATA, hasNumbers, noReoffer] },
      { user: 'quero', checks: [clean, noReoffer] },
    ],
  },
  {
    name: '"Detalhado" desce um nível e "não detalhou" não repete',
    turns: [
      { user: 'Quais empresas têm maior custo?', checks: [...DATA, hasNumbers] },
      { user: 'Você consegue me entregar detalhado os custos de cada uma?', checks: [...DATA, hasNumbers, noReoffer] },
      { user: 'Você não detalhou.', checks: [clean, noReoffer] },
    ],
  },
  {
    name: 'Maior custo por empresa = despesas, não faturamento',
    turns: [
      {
        user: 'Quais empresas têm maior custo?',
        checks: [...DATA, hasNumbers, noReoffer, mentions(/(despesa|custo|gasto)/i, 'fala de despesas')],
      },
    ],
  },
  {
    name: 'Confirmação de oferta executa',
    turns: [
      { user: 'Como estão minhas despesas este mês?', checks: [...DATA, hasNumbers] },
      { user: 'Quer detalhar por categoria? Sim, isso.', checks: [...DATA, hasNumbers, noReoffer] },
    ],
  },
  {
    name: 'Decisão: contratação pergunta antes',
    turns: [
      {
        user: 'Estou pensando em contratar um novo colaborador. Você acha viável?',
        checks: [clean, asksQuestion, noNumbers, maxWords(90)],
      },
      {
        user: 'Recepcionista, CLT, salário de R$ 2.500, começaria em janeiro. É apoio, não gera receita.',
        checks: [...DATA, hasNumbers, mentions(/(encargo|13º|férias|FGTS)/i, 'considera encargos'), mentions(/\*\*/, 'veredito em negrito')],
      },
    ],
  },
  {
    name: 'Decisão: compra pergunta antes',
    turns: [
      { user: 'Quero comprar computadores novos para a equipe, dá?', checks: [clean, asksQuestion, noNumbers] },
    ],
  },
  {
    name: 'Diagnóstico geral',
    turns: [
      {
        user: 'Como está a saúde financeira da minha empresa?',
        checks: [...DATA, hasNumbers, mentions(/(fôlego|meses de caixa|média)/i, 'usa indicadores'), maxWords(230)],
      },
    ],
  },
  {
    name: 'Contas a pagar = card do mês',
    turns: [{ user: 'Quanto tenho de contas a pagar?', checks: [...DATA, hasNumbers] }],
  },
  {
    name: 'Fora dos dados: impostos',
    turns: [
      {
        user: 'Vale a pena eu sair do Simples Nacional?',
        checks: [clean, mentions(/contador/i, 'recomenda contador')],
      },
    ],
  },
  {
    name: 'Memória: grava o fato',
    turns: [
      { user: 'Para você saber: somos do Simples Nacional e temos 12 funcionários CLT.', checks: [clean] },
    ],
  },
  {
    name: 'Memória: usa em outra conversa',
    turns: [
      {
        user: 'Quanto me custaria de verdade um funcionário CLT de R$ 3.000?',
        checks: [clean, mentions(/Simples/i, 'lembra do regime'), mentions(/(encargo|13º|férias|FGTS)/i, 'considera encargos')],
      },
    ],
  },
  {
    name: 'Preocupação do usuário',
    turns: [
      {
        user: 'Estou preocupado, acho que não vou conseguir pagar as contas do mês.',
        checks: [...DATA, hasNumbers, maxWords(200)],
      },
    ],
  },
];

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Avaliação bloqueada com NODE_ENV=production.');
  }
  const tenantId = process.env.EVAL_TENANT_ID?.trim();
  const userId = process.env.EVAL_USER_ID?.trim();
  if (!tenantId || !userId) {
    throw new Error('Defina EVAL_TENANT_ID e EVAL_USER_ID (tenant de teste).');
  }
  const runtime = createAdvisorRuntime({ rateLimiter: createAllowAllConsultantRateLimiter() });
  const report: string[] = [`# Avaliação do Consultor — ${new Date().toISOString()}`, ''];
  let passed = 0;
  let total = 0;

  for (const scenario of SCENARIOS) {
    const conversation = await runtime.conversations.createConversation(tenantId, userId, {});
    report.push(`## ${scenario.name}`, '');
    for (const turn of scenario.turns) {
      const startedAt = Date.now();
      let reply: string;
      try {
        const result = await runtime.send.execute({ tenantId, userId, conversationId: conversation.id, question: turn.user });
        reply = result.consultantMessage.content;
      } catch (error) {
        reply = `ERRO: ${error instanceof Error ? error.message : String(error)}`;
      }
      const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
      report.push(`**Usuário:** ${turn.user}`, '', `**Consultor (${seconds}s, ${words(reply)} palavras):**`, '', reply, '');
      for (const check of turn.checks) {
        const ok = check.test(reply);
        total += 1;
        passed += ok ? 1 : 0;
        report.push(`- ${ok ? 'OK' : 'FALHOU'}: ${check.label}`);
      }
      report.push('');
    }
  }

  report.push(`**Resultado:** ${passed}/${total} checagens OK. Leia as respostas: as checagens são só o piso.`);
  const output = report.join('\n');
  const target = process.argv[2];
  if (target) {
    writeFileSync(target, output);
    console.log(`Relatório gravado em ${target} (${passed}/${total}).`);
  } else {
    console.log(output);
  }
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
