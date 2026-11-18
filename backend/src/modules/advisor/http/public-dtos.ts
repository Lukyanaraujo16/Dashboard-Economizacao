/**
 * Contratos públicos F13.4 — congelados.
 * Sem API key, sem prompt financeiro, sem ai_runs, sem erro de vendor.
 */

export type PublicConsultantStatus =
  | 'ACTIVE'
  | 'DISABLED'
  | 'NOT_CONFIGURED'
  | 'UNAVAILABLE';

export type PublicAiProviderId = 'OPENAI' | 'ANTHROPIC';

export type PublicAiTonePreset =
  | 'PROFISSIONAL_OBJETIVO'
  | 'CONSULTIVO'
  | 'DIDATICO'
  | 'AMIGAVEL'
  | 'EXECUTIVO'
  | 'PERSONALIZADO';

export type PublicAiEmojiPreference = 'NONE' | 'MODERATE' | 'FREE';

/** Configuração global do Consultor (identidade, modelo, tom). Herdada por todas as empresas. */
export type PublicAdminConsultantGlobalSettings = {
  /** null = ainda nos defaults do código (nenhuma versão persistida). */
  readonly version: number | null;
  readonly enabled: boolean;
  readonly provider: PublicAiProviderId;
  readonly model: string;
  readonly consultantName: string;
  readonly tonePreset: PublicAiTonePreset;
  readonly tone: string | null;
  readonly emojiPreference: PublicAiEmojiPreference;
  readonly guidelines: string | null;
  readonly updatedAt: string | null;
};

export type PublicAdminConsultantGlobalVersion = Omit<
  PublicAdminConsultantGlobalSettings,
  'version' | 'updatedAt'
> & {
  readonly version: number;
  readonly restoredFromVersion: number | null;
  readonly createdAt: string;
  readonly createdByName: string | null;
};

/**
 * Consultor de uma empresa: valores efetivos herdados (somente leitura) + complementos editáveis.
 * Campos planos provider, model, consultantName, tonePreset, tone, emojiPreference e configured mantidos para
 * clientes antigos (leitura); são sempre os valores globais efetivos.
 */
export type PublicAdminConsultantSettings = {
  readonly configured: boolean;
  readonly status: 'ACTIVE' | 'DISABLED';
  readonly disabledReason: 'GLOBAL' | 'TENANT' | null;
  readonly companyName: string | null;
  /** Interruptores gravados pela empresa (o que o admin escolheu). */
  readonly consultantEnabled: boolean;
  readonly proactiveEnabled: boolean;
  /** Proatividade efetiva: escolha da empresa E Consultor ativo (empresa e global). */
  readonly proactiveEffective: boolean;
  readonly hasTenantComplements: boolean;
  readonly settingsVersion: number | null;
  readonly provider: PublicAiProviderId;
  readonly model: string;
  readonly consultantName: string;
  readonly businessSegment: string | null;
  readonly businessDescription: string | null;
  readonly adminPrompt: string | null;
  readonly tonePreset: PublicAiTonePreset;
  readonly tone: string | null;
  readonly emojiPreference: PublicAiEmojiPreference;
  readonly globalEnabled: boolean;
  readonly updatedAt: string | null;
};

export type PublicConsultantModelOption = {
  readonly id: string;
  readonly label: string;
};

export type PublicConsultantProviderOption = {
  readonly id: PublicAiProviderId;
  readonly label: string;
  readonly models: readonly PublicConsultantModelOption[];
};

export type PublicConsultantTonePresetOption = {
  readonly id: PublicAiTonePreset;
  readonly label: string;
};

export type PublicConsultantEmojiPreferenceOption = {
  readonly id: PublicAiEmojiPreference;
  readonly label: string;
};

export type PublicConsultantOptions = {
  readonly providers: readonly PublicConsultantProviderOption[];
  readonly tonePresets: readonly PublicConsultantTonePresetOption[];
  readonly emojiPreferences: readonly PublicConsultantEmojiPreferenceOption[];
};

export type PublicConsultantProviderCredentialSource = 'MANAGED' | 'ENV' | 'NONE';

export type PublicConsultantProviderStatus = {
  readonly provider: PublicAiProviderId;
  readonly configured: boolean;
  readonly source: PublicConsultantProviderCredentialSource;
  readonly displayHint: string | null;
  readonly configuredAt: string | null;
};

export type PublicKnowledgeEntry = {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly contentType: 'TEXT';
  readonly status: 'ACTIVE' | 'DISABLED';
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type PublicKnowledgeDocument = {
  readonly id: string;
  readonly title: string;
  readonly originalFileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly status: 'ACTIVE' | 'DISABLED';
  readonly processingStatus: 'UPLOADED' | 'PROCESSING' | 'READY' | 'FAILED';
  readonly chunkCount: number;
  readonly extractedCharCount: number;
  readonly processingErrorCode: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly processedAt: string | null;
};

export type PublicConsultantUserStatus = {
  readonly status: PublicConsultantStatus;
  readonly consultantName: string;
};

export type PublicConsultantConversation = {
  readonly id: string;
  readonly title: string | null;
  readonly status: 'OPEN' | 'CLOSED';
  readonly startedAt: string;
  readonly lastMessageAt: string;
};

export type PublicConsultantMessage = {
  readonly id: string;
  readonly senderType: 'USER' | 'CONSULTANT' | 'SYSTEM';
  readonly content: string;
  readonly createdAt: string;
};

export type PublicConsultantConversationDetail = PublicConsultantConversation & {
  readonly messages: readonly PublicConsultantMessage[];
};

export const ADVISOR_ADMIN_FIELD_LIMITS = {
  consultantName: 40,
  businessSegment: 120,
  businessDescription: 2_000,
  adminPrompt: 4_000,
  globalGuidelines: 4_000,
  tone: 500,
  knowledgeTitle: 200,
  knowledgeContent: 8_000,
  conversationTitle: 200,
  messageContent: 4_000,
  credential: 512,
} as const;
