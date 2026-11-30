# ADR-053 — Consultor: postura consultiva, memória da empresa e indicadores

**Status:** aceito (2026-11-27)
**Complementa:** ADR-051 (modo agente) e ADR-052 (configuração global).

## Contexto

Com o modo agente, o Consultor já consultava toda a Dashboard. A postura de consultor, porém, só aparecia
em perguntas de decisão. Nos outros casos:

- Perguntas de dado recebiam só o número, sem leitura.
- O agente não fazia alertas proativos.
- Quando o usuário respondia "isso" a uma oferta, o agente repetia a oferta em vez de executá-la.
- "Quanto faturou cada empresa?" não era entendido como faturamento por centro de custo.
- Fatos que o usuário contava (regime tributário, setor, objetivos) se perdiam entre conversas.
- O modelo recalculava médias à mão, com resultados inconsistentes.

## Decisão

1. **Instruções** (`domain/advisor-agent-instructions.ts`):
   - Cada resposta traz uma frase de leitura comparada a uma referência, como média, mês anterior, meta ou teto.
   - O agente é proativo, mas só alerta com base em dado.
   - Toda confirmação de oferta é executada imediatamente.
   - Unidades, filiais e "empresas" do tenant são tratadas como centros de custo.
   - O tamanho da resposta é proporcional à pergunta.
   - Para contratação CLT, o agente declara a premissa de encargos.
   - Em perguntas fora dos dados (impostos, legislação), dá uma orientação geral e recomenda o contador.
2. **Tool `cost_center_ranking`** (`domain/advisor-agent-tools.ts`): traz o faturamento (`monthlyBilling`) e as despesas
   (`monthlyExpenses`) oficiais de cada centro ativo no mês, ordenados pela métrica pedida (`billing` ou `expenses`).
   O fluxo é filtrado pelo centro e exige `costCenterCashSplit`, com a mesma regra de `billing_by_cost_center`.
   Centro indisponível retorna `null`, nunca zero. O teto é de 40 centros por chamada.
   `billingMinusExpenses` não é lucro.
3. **Tool `consultant_indicators`**: indicadores derivados de peças oficiais, sem fórmula nova de faturamento,
   despesa ou resultado.
   - Janela: os últimos N meses **fechados** (N = 3, 6 ou 12), sem incluir o mês corrente.
   - Médias de `monthlyBilling`, `monthlyExpenses`, `realized.inflows`, `realized.outflows` e
     `realized.result`, calculadas apenas sobre os meses com dado.
   - `billingMinusExpenses` = média de faturamento − média de despesas. **Não é lucro.**
   - `bankBalance` = último saldo bancário oficial consolidado (`resolveOfficialBankBalanceBase`).
   - `cashRunwayMonths` = saldo oficial ÷ média de saídas realizadas. Fica `null` sem saldo ou sem saídas.
   - `billingVsAveragePercent` compara o último mês fechado com a média.
4. **Memória da empresa** (tabela `ai_company_memories`, `domain/advisor-company-memory.ts`):
   - A tool `remember_company_fact` grava um fato de até 280 caracteres, em uma linha.
   - A tool `forget_company_fact` apaga um fato pelo id.
   - Teto de 40 fatos por tenant: o mais antigo sai quando um novo entra.
   - O tenant vem sempre do runtime.
   - No modo agente, os fatos entram como bloco `COMPANY_MEMORY` (`UNTRUSTED`, delimitado), antes da pergunta.
   - Número financeiro oficial nunca é gravado.
   - É a única escrita do agente, e não altera dado financeiro.
5. **Linguagem leiga e mês corrente** (feedback do consultor responsável, 2026-11-27):
   - O usuário é tratado como leigo: o agente não usa jargão ("centro de custo", "saídas realizadas", "resultado de caixa") sem explicar e chama as unidades pelo nome.
   - "Despesa" e "gasto" significam sempre o card Despesas (pago + a pagar no prazo), nunca só as saídas realizadas.
   - O horizonte padrão é o mês corrente. Outros horizontes entram só quando pedidos ou como comparação.
   - Quando o usuário corrige um número, o agente responde já com o valor certo.
   - Sem travessão: as instruções proíbem, e `normalizeAdvisorAgentMarkdown` troca o travessão entre palavras por vírgula.
   - A tool `dashboard_month_expenses_by_category` mostra as despesas do mês por categoria e fecha com o card. O pago vem de `realizedByCategory.outflows`; o a pagar, dos títulos de `selectExpectedOpenPayables`, agrupados pela categoria do título (título com várias categorias = "Mais de uma categoria").
   - `dashboard_expense_composition` (estoque total em aberto) fica marcada como "não é a despesa do mês".
6. **Sem fatos pré-carregados no agente** (2026-11-27): o bloco `FINANCIAL_FACTS` (empresa inteira, só caixa
   realizado e categorias do já pago) deixa de ser enviado no modo agente. Com ele, o modelo respondia
   "custos" com as saídas pagas (sem o a pagar do card Despesas), ignorava a unidade pedida e repetia a mesma
   resposta em confirmações. Agora todo número vem de tool, com período e unidade explícitos.
   `financial_month_summary` deixou de trazer categorias do realizado; categorias de custo vêm de
   `dashboard_month_expenses_by_category`, que devolve primeiro o total do card e as categorias combinadas.
7. **Sem repetição** (2026-11-27):
   - Nas instruções, "detalhar" desce um nível. Por exemplo, os totais por unidade viram as categorias de cada unidade.
   - O agente não repete uma resposta anterior.
   - Em caso de dúvida, faz uma pergunta curta com opções.
   - O filtro por unidade continua valendo nos pedidos seguintes.
   - Proteção em código: `isAdvisorAgentRepetition`, em `run-advisor-agent.ts`, compara a resposta com a anterior. A resposta conta como repetição se ao menos 60% dos trechos de três palavras forem iguais, ou se trouxer só valores em R$ que já tinham sido citados.
   - Nesse caso, o agente recebe um aviso de plataforma e faz uma nova tentativa, uma única vez por resposta. O evento é registrado no log como `advisor_agent_repetition_retry`.
8. **Oferta aceita explícita** (2026-11-27): quando a mensagem é só uma confirmação curta ("quero", "sim, pode",
   "me mostre"; até 5 palavras, todas de confirmação), o backend extrai a última frase de oferta da resposta
   anterior (`extractAdvisorAgentOffer`). Ela vai ao agente como bloco de plataforma "OFERTA ACEITA",
   mandando executar exatamente aquela oferta. O texto da oferta vai citado como dado.
9. **Avisos de turno fora do system** (2026-11-30): "OFERTA ACEITA" e o aviso de repetição usam o bloco
   `TURN_DIRECTIVE` (trust `PLATFORM`). Os providers o enviam como mensagem logo após a pergunta do usuário,
   não no system prompt. No fim de ~10 mil caracteres de regras, o modelo às vezes ignorava a oferta aceita e
   repetia a resposta anterior. Isso foi observado em produção, de forma intermitente.
   O detector de repetição também mudou:
   - **Valores em R$:** é repetição quando ao menos 2 valores, e ao menos metade dos valores da resposta, já estavam na resposta anterior. Antes exigia todos.
   - **Texto:** a semelhança passa a ser medida sobre a resposta nova.
   - **Caso real:** em produção, a resposta repetida acrescentou o total de despesas e escapou da regra antiga.
10. **Confirmação sem oferta explícita** (2026-11-30): quando a confirmação curta não tem "posso…/se quiser…" antes, o `TURN_DIRECTIVE` traz a última frase da resposta anterior como o ponto a detalhar. Ele manda usar dados das tools, manter o mesmo período e a mesma unidade, e não puxar tema de fora da conversa.
    - O caso real foi "Vale olhar onde essa estrutura está concentrada" → "me mostre" → resposta sobre "precificação". O modelo tirou o tema da base de conhecimento do tenant, sem consultar nenhuma tool.
    - As instruções também proíbem oferecer análises que a Dashboard não tem como entregar e usar COMPANY_MEMORY/TENANT_KNOWLEDGE como pauta.
    - O log `advisor_agent_answered` ganhou os campos `acceptedOffer` e `companyMemoryFacts`.
11. **Caso Clinica Life (2026-11-30)**: conversa de 62 mensagens.
    - **Histórico:** vai até 40 turnos. Os 20 mais recentes vão inteiros. Nos mais antigos, a mensagem do usuário vai com até 600 caracteres e a do consultor com até 300, marcadas `[resumido]`. Antes, a correção "a reserva não é despesa" saía da janela de 20 turnos.
    - **Detector de repetição:** compara a resposta nova com as 3 últimas respostas, não só com a última. Caso real: o "quero" repetiu a resposta de contratação de dois turnos antes.
    - **Memória:** correções do usuário sobre como ler os dados dele passam a ser gravadas com `remember_company_fact`.
    - **Custos:** reserva, aplicação, empréstimo e transferência aparecem separados dos custos operacionais. O total do card não muda.
    - **Insights:** `dashboard_executive_insights` saiu do agente. Ele usa competência, não aparece na Home e contradizia os cards ("99,8% particulares" contra 85,4% de convênio).
12. **Base de conhecimento universal** (2026-11-30):
    - **Fonte:** o documento do consultor responsável, `docs/consultor/base-conhecimento-consultor-empresarial.md`. É o mesmo para todas as empresas, versionado e revisado como código.
    - **Como chega ao modelo:** o agente recebe o índice das 16 seções na descrição da tool `consult_knowledge_base` e busca a seção por número ou por tema. A busca é lexical, sem acento, com radical. Ele não recebe o documento inteiro, que tem cerca de 36 mil caracteres.
    - **Prioridade:** a base prevalece sobre o conhecimento geral do modelo e sobre TENANT_KNOWLEDGE.
    - **Impostos:** são respondidos só com o que está na base. Caso real: o agente afirmou que dividendo "continua isento", contrariando a Lei 15.270/2025, que está na seção 16.
    - **Orçamento do contexto:** o modo agente passa a usar `ADVISOR_AGENT_CONTEXT_CHAR_BUDGET` (80 mil caracteres). Antes eram 24 mil, e só as instruções ocupavam cerca de 18 mil, então o TENANT_KNOWLEDGE cadastrado por empresa era cortado quase todo.
    - **Legado:** o pipeline legado continua com 24 mil.
    - **Se o arquivo faltar:** a tool não é publicada e o log registra `advisor_platform_knowledge_unavailable`.
    - **Conteúdo, 17 seções:** o MD juntou as duas versões do consultor responsável. A base é o MD original, completado com o "PDF em blocos", que é mais recente: navegação da dash (Realizado × Previsto, horizonte), rotina obrigatória de meta, teto e alertas, receitas a categorizar e a seção 17, Precificação. Os 21 blocos cadastrados por tenant vieram desse PDF.
13. **Diagnóstico com os números da tela** (2026-11-30):
    - **Sobra do mês:** no teste em produção, "Como está minha empresa?" citou como sobra os R$ 104 mil do caixa realizado (`cashResult`). O card Resultado da Home mostrava R$ 25,4 mil, com margem de 11,6%. O resumo do agente não trazia o card Resultado (`managerialResult = billing − monthlyExpenses`, docs/11 CASH-4B). Agora `financial_month_summary` traz `monthResult` e a margem. "Resultado", "sobra" e "margem" sempre se referem ao card, e o `cashResult` fica só para o que entrou e saiu do caixa.
    - **Alertas que faltaram:** a mesma resposta não avisou os vencidos, a meta não definida nem o teto não definido.
    - **Nova tool `consultant_month_checkup`:** numa chamada, traz cards, Resultado e margem, pendências (vencidos, hoje, a vencer), meta, teto, saldo e projeção de 3 meses, com códigos de alerta determinísticos. A resposta abre pelos alertas, como manda a seção 8 da base.
14. **Avaliação** (`backend/scripts/advisor-consultant-eval.ts`): conversas-padrão rodadas com LLM real e
   checagens objetivas. Roda só fora de produção, porque grava conversas e memória e consome tokens.

## Consequências

- A qualidade depende do modelo configurado. `gpt-4o-mini` é o padrão técnico da OpenAI, mas é fraco para
  o papel de consultor. Prefira `gpt-5.4-mini` ou `claude-sonnet-5`.
- A memória ainda não tem tela no Admin. Para consultar ou apagar, peça ao próprio Consultor ou use o banco.
- Indicadores fora do escopo desta decisão: prazo médio de recebimento e pagamento (exige data de emissão
  confiável) e custo fixo vs. variável (exige classificar as categorias).
- Migration: `20261127120000_advisor_company_memory`. O rollback está no próprio arquivo.
