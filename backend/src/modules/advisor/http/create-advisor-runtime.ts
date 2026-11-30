import { loadEnvironment, type Environment } from '../../../config/env.js';
import {
  createAnthropicProvider,
  createFakeIaProvider,
  createIaProviderRegistry,
  createOpenAiProvider,
  type IaProviderRegistry,
} from '../../../infrastructure/ai/index.js';
import { getPrismaClient } from '../../../infrastructure/database/prisma.js';
import { resolvePlatformAiApiKey } from '../domain/resolve-platform-ai-key.js';
import type { AiProviderId } from '../domain/types.js';
import { createAdvisorPlatformCredentialRepository } from '../repositories/advisor-platform-credential.repository.js';
import { createAnalyticsService } from '../../analytics/services/analytics.service.js';
import { createMonthlyCashFlowService } from '../../analytics/services/monthly-cash-flow.service.js';
import { createCostCenterAllocationReadRepository } from '../../finance/repositories/cost-center-allocation-read.repository.js';
import { createCostCenterReadRepository } from '../../finance/repositories/cost-center-read.repository.js';
import { createFinancialCategoryReadRepository } from '../../finance/repositories/financial-category-read.repository.js';
import { createLedgerReadRepository } from '../../finance/repositories/ledger-read.repository.js';
import { createPayableReadRepository } from '../../finance/repositories/payable-read.repository.js';
import { createPartyReadRepository } from '../../finance/repositories/party-read.repository.js';
import { createReceivableReadRepository } from '../../finance/repositories/receivable-read.repository.js';
import { createReportCashDetailsService } from '../../reports/services/report-cash-details.service.js';
import { createCashRealizedDetailsService } from '../../analytics/services/cash-realized-details.service.js';
import { createExpenseCeilingRepository } from '../../dashboard/repositories/expense-ceiling.repository.js';
import { createRevenueGoalRepository } from '../../dashboard/repositories/revenue-goal.repository.js';
import { createAdvisorConversationRepository } from '../repositories/advisor-conversation.repository.js';
import { createProactiveInsightRepository } from '../repositories/proactive-insight.repository.js';
import type { AdvisorConversationRepository } from '../repositories/advisor-conversation.repository.js';
import { createAdvisorKnowledgeDocumentRepository } from '../repositories/advisor-knowledge-document.repository.js';
import { createAdvisorKnowledgeRepository } from '../repositories/advisor-knowledge.repository.js';
import { createAdvisorAnalyticalResultRepository } from '../repositories/advisor-analytical-result.repository.js';
import { createAdvisorRunRepository } from '../repositories/advisor-run.repository.js';
import { createConsultantConfigRepository } from '../repositories/consultant-config.repository.js';
import {
  createEffectiveConsultantConfigResolver,
  type EffectiveConsultantConfigResolver,
} from '../services/effective-consultant-config.service.js';
import type { ConsultantRateLimiter } from '../domain/consultant-rate-limit.js';
import {
  createAdvisorAnalyticalToolExecutor,
  createAdvisorCashBreakdownService,
  createAdvisorCashComparisonService,
  createAdvisorCashMovementLinesService,
} from '../domain/advisor-analytical-tools.js';
import { createAdvisorNominalDimensionService } from '../domain/advisor-nominal-tools.js';
import { createAdvisorCostCenterDimensionService } from '../domain/advisor-cost-center-tools.js';
import { createAdvisorPayableTitlesService } from '../domain/advisor-payable-titles-tools.js';
import { createCounterpartyIdentityService } from '../domain/load-counterparty-identity-population.js';
import { createBuildAdvisorContext } from '../services/build-advisor-context.js';
import { createAdvisorAgentToolExecutor } from '../domain/advisor-agent-tools.js';
import { createAdvisorCompanyMemoryToolExecutor } from '../domain/advisor-company-memory.js';
import { createPlatformKnowledgeToolExecutor, loadPlatformKnowledge } from '../domain/platform-knowledge.js';
import { createAdvisorCompanyMemoryRepository } from '../repositories/advisor-company-memory.repository.js';
import { createContaAzulBalanceSnapshotRepository } from '../../integrations/conta-azul/repositories/balance-snapshot.repository.js';
import {
  createCashBalanceHistoryService,
  resolveOfficialBankBalanceBase,
} from '../../dashboard/services/cash-balance-history.service.js';
import { createAdvisorDashboardToolExecutor } from '../domain/advisor-dashboard-tools.js';
import { buildDashboardOverviewFacade } from '../../dashboard/services/build-dashboard-overview-facade.js';
import {
  createAllowAllConsultantRateLimiter,
  createFailingConsultantRateLimiter,
  createRedisConsultantRateLimiter,
  type RedisEvalClient,
} from '../services/consultant-rate-limiter.js';
import {
  createSendAdvisorMessage,
  type SendAdvisorMessage,
} from '../services/send-advisor-message.js';

export const FAKE_OPENAI_CONSULTANT_TEXT = 'Resposta simulada OpenAI do Consultor.';
export const FAKE_ANTHROPIC_CONSULTANT_TEXT = 'Resposta simulada Anthropic do Consultor.';

export type AdvisorRuntimeEnvironment = Pick<
  Environment,
  'nodeEnv' | 'openaiApiKey' | 'anthropicApiKey'
> &
  Partial<Pick<Environment, 'integrationEncryptionKey' | 'advisorMode'>>;

export type AdvisorRuntime = {
  /** Configuração efetiva do Consultor (global + tenant). */
  readonly settings: EffectiveConsultantConfigResolver;
  readonly conversations: AdvisorConversationRepository;
  readonly send: SendAdvisorMessage;
  readonly providers: IaProviderRegistry;
  readonly rateLimiter: ConsultantRateLimiter;
  readonly nodeEnv: string;
  readonly openaiApiKey: string | null;
  readonly anthropicApiKey: string | null;
  readonly resolveProviderApiKey: (provider: AiProviderId) => Promise<string | null>;
};

export type CreateAdvisorRuntimeOptions = {
  readonly environment?: AdvisorRuntimeEnvironment;
  readonly send?: SendAdvisorMessage;
  readonly redis?: RedisEvalClient;
  readonly rateLimiter?: ConsultantRateLimiter;
};

/**
 * Registry de teste: dois Fakes com textos distintos (A≠B).
 * Fora de test: adapters reais; keys podem ser null (generate falha só na chamada).
 */
export function createAdvisorIaProviderRegistry(
  environment: AdvisorRuntimeEnvironment,
  resolveProviderApiKey?: (provider: AiProviderId) => Promise<string | null>,
): IaProviderRegistry {
  if (environment.nodeEnv === 'test') {
    return createIaProviderRegistry({
      openai: createFakeIaProvider({ id: 'OPENAI', text: FAKE_OPENAI_CONSULTANT_TEXT }),
      anthropic: createFakeIaProvider({ id: 'ANTHROPIC', text: FAKE_ANTHROPIC_CONSULTANT_TEXT }),
    });
  }

  return createIaProviderRegistry({
    openai: createOpenAiProvider({
      apiKey: environment.openaiApiKey,
      resolveApiKey: resolveProviderApiKey
        ? () => resolveProviderApiKey('OPENAI')
        : undefined,
    }),
    anthropic: createAnthropicProvider({
      apiKey: environment.anthropicApiKey,
      resolveApiKey: resolveProviderApiKey
        ? () => resolveProviderApiKey('ANTHROPIC')
        : undefined,
    }),
  });
}

export function createResolveProviderApiKey(deps: {
  readonly findEncryptedSecret: (provider: AiProviderId) => Promise<string | null>;
  readonly encryptionKey: Buffer | null;
  readonly envOpenAi: string | null;
  readonly envAnthropic: string | null;
}): (provider: AiProviderId) => Promise<string | null> {
  return async (provider) => {
    const ciphertext = await deps.findEncryptedSecret(provider);
    return resolvePlatformAiApiKey({
      provider,
      platformCiphertext: ciphertext,
      encryptionKey: deps.encryptionKey,
      envOpenAi: deps.envOpenAi,
      envAnthropic: deps.envAnthropic,
    });
  };
}

export function createAdvisorRuntime(options: CreateAdvisorRuntimeOptions = {}): AdvisorRuntime {
  const environment = options.environment ?? loadEnvironment();
  const prisma = getPrismaClient();
  const settings = createEffectiveConsultantConfigResolver({
    repository: createConsultantConfigRepository(prisma),
  });
  const knowledge = createAdvisorKnowledgeRepository(prisma);
  const documentKnowledge = createAdvisorKnowledgeDocumentRepository(prisma);
  const conversations = createAdvisorConversationRepository(prisma);
  const platformCredentials = createAdvisorPlatformCredentialRepository(prisma);
  const resolveProviderApiKey = createResolveProviderApiKey({
    findEncryptedSecret: async (provider) => {
      const stored = await platformCredentials.findByProvider(provider);
      return stored?.encryptedSecret ?? null;
    },
    encryptionKey: environment.integrationEncryptionKey ?? null,
    envOpenAi: environment.openaiApiKey,
    envAnthropic: environment.anthropicApiKey,
  });
  const runs = createAdvisorRunRepository(prisma);
  const receivables = createReceivableReadRepository(prisma);
  const payables = createPayableReadRepository(prisma);
  const categories = createFinancialCategoryReadRepository(prisma);
  const costCenterAllocations = createCostCenterAllocationReadRepository(prisma);
  const costCenters = createCostCenterReadRepository(prisma);
  const analytics = createAnalyticsService({
    receivables,
    payables,
    categories,
    costCenterAllocations,
  });
  const ledger = createLedgerReadRepository(prisma);
  const cashFlow = createMonthlyCashFlowService({
    ledger,
    receivables,
    payables,
    categories,
    costCenterAllocations,
  });
  const cashComparison = createAdvisorCashComparisonService({ cashFlow });
  const cashBreakdown = createAdvisorCashBreakdownService({
    cashFlow,
    costCenters,
  });
  const cashMovements = createAdvisorCashMovementLinesService({
    reportCashDetails: createReportCashDetailsService({
      ledger,
      receivables,
      payables,
      categories,
      parties: createPartyReadRepository(prisma),
      costCenters: createCostCenterReadRepository(prisma),
      costCenterAllocations,
    }),
  });
  const cashNominal = createAdvisorNominalDimensionService({
    details: createCashRealizedDetailsService({
      ledger,
      receivables,
      payables,
      categories,
      parties: createPartyReadRepository(prisma),
      costCenterAllocations,
    }),
    categories,
  });
  const parties = createPartyReadRepository(prisma);
  const counterpartyIdentity = createCounterpartyIdentityService({
    ledger,
    receivables,
    payables,
    parties,
  });
  const cashCostCenter = createAdvisorCostCenterDimensionService({
    cashFlow,
    ledger,
    receivables,
    payables,
    costCenters,
    costCenterAllocations,
    parties,
    categories,
  });
  const payableTitles = createAdvisorPayableTitlesService({
    payables,
    categories,
    parties,
    costCenters,
    costCenterAllocations,
  });
  const analyticalTools = createAdvisorAnalyticalToolExecutor({
    cashComparison,
    cashBreakdown,
    cashMovements,
    cashNominal,
    cashCostCenter,
    payableTitles,
  });
  const cashBalanceHistory = createCashBalanceHistoryService({
    snapshots: createContaAzulBalanceSnapshotRepository(prisma),
  });
  const companyMemory = createAdvisorCompanyMemoryRepository(prisma);
  const agentTools = createPlatformKnowledgeToolExecutor({
    sections: loadPlatformKnowledge(),
    base: createAdvisorCompanyMemoryToolExecutor({
    base: createAdvisorDashboardToolExecutor({
      base: createAdvisorAgentToolExecutor({
        base: analyticalTools,
        deps: {
          cashFlow,
          analytics,
          costCenters,
          bankBalance: (request) => resolveOfficialBankBalanceBase(cashBalanceHistory, request),
        },
      }),
      deps: { facade: buildDashboardOverviewFacade({ prisma }), costCenters, categories },
    }),
    store: companyMemory,
  }),
  });
  const context = createBuildAdvisorContext({
    settings,
    knowledge,
    conversations,
    cashFlow,
    analytics,
    cashComparison,
    documentKnowledge,
    presentedInsights: createProactiveInsightRepository(prisma),
  });
  const providers = createAdvisorIaProviderRegistry(environment, resolveProviderApiKey);
  const rateLimiter =
    options.rateLimiter ??
    (options.redis
      ? createRedisConsultantRateLimiter({
          redis: options.redis,
          nodeEnv: environment.nodeEnv,
        })
      : environment.nodeEnv === 'test'
        ? createAllowAllConsultantRateLimiter()
        : createFailingConsultantRateLimiter());
  const send =
    options.send ??
    createSendAdvisorMessage({
      settings,
      conversations,
      runs,
      analyticalResults: createAdvisorAnalyticalResultRepository(prisma),
      context,
      providers,
      rateLimiter,
      analyticalTools,
      cashComparison,
      counterpartyIdentity,
      monthlyPlanning: {
        cashFlow,
        revenueGoals: createRevenueGoalRepository(prisma),
        expenseCeilings: createExpenseCeilingRepository(prisma),
      },
      dailyCashMovements: {
        details: createCashRealizedDetailsService({
          ledger,
          receivables,
          payables,
          categories,
          parties,
          costCenterAllocations,
        }),
        costCenters,
      },
      ...((environment.advisorMode ?? 'agent') === 'agent' ? { agent: { tools: agentTools, companyMemory } } : {}),
    });

  return {
    settings,
    conversations,
    send,
    providers,
    rateLimiter,
    nodeEnv: environment.nodeEnv,
    openaiApiKey: environment.openaiApiKey,
    anthropicApiKey: environment.anthropicApiKey,
    resolveProviderApiKey,
  };
}
