export type ConsultantProviderId = 'OPENAI' | 'ANTHROPIC';

export type ConsultantStatus = 'ACTIVE' | 'DISABLED';

export type ConsultantKnowledgeStatus = 'ACTIVE' | 'DISABLED';

export type ConsultantKnowledgeContentType = 'TEXT';

export type ConsultantTonePreset =
  | 'PROFISSIONAL_OBJETIVO'
  | 'CONSULTIVO'
  | 'DIDATICO'
  | 'AMIGAVEL'
  | 'EXECUTIVO'
  | 'PERSONALIZADO';

export type ConsultantEmojiPreference = 'NONE' | 'MODERATE' | 'FREE';

/** Motivo de o Consultor estar desativado para a empresa. */
export type ConsultantDisabledReason = 'GLOBAL' | 'TENANT';

/**
 * Configuração do Consultor por empresa. Provider, modelo, nome, tom e emojis são
 * herdados da configuração global (somente leitura aqui).
 */
export type ConsultantSettings = {
  readonly configured: true;
  readonly status: ConsultantStatus;
  readonly disabledReason: ConsultantDisabledReason | null;
  readonly companyName: string | null;
  /** Escolhas gravadas pela empresa. */
  readonly consultantEnabled: boolean;
  readonly proactiveEnabled: boolean;
  /** Proatividade efetiva (escolha da empresa e Consultor ativo). */
  readonly proactiveEffective: boolean;
  readonly hasTenantComplements: boolean;
  readonly settingsVersion: number | null;
  readonly provider: ConsultantProviderId;
  readonly model: string;
  readonly consultantName: string;
  readonly businessSegment: string | null;
  readonly businessDescription: string | null;
  readonly adminPrompt: string | null;
  readonly tonePreset: ConsultantTonePreset;
  readonly tone: string | null;
  readonly emojiPreference: ConsultantEmojiPreference;
  readonly globalEnabled: boolean;
  readonly updatedAt: string | null;
};

/** Campos que a empresa pode alterar (PATCH-like: todos opcionais). */
export type UpdateTenantConsultantInput = {
  readonly consultantEnabled?: boolean;
  readonly proactiveEnabled?: boolean;
  readonly businessSegment?: string | null;
  readonly businessDescription?: string | null;
  readonly adminPrompt?: string | null;
};

/** Configuração global do Consultor (vale para todas as empresas). */
export type ConsultantGlobalSettings = {
  readonly version: number | null;
  readonly enabled: boolean;
  readonly provider: ConsultantProviderId;
  readonly model: string;
  readonly consultantName: string;
  readonly tonePreset: ConsultantTonePreset;
  readonly tone: string | null;
  readonly emojiPreference: ConsultantEmojiPreference;
  readonly guidelines: string | null;
  readonly updatedAt: string | null;
};

export type UpdateConsultantGlobalSettingsInput = {
  readonly enabled: boolean;
  readonly provider: ConsultantProviderId;
  readonly model: string;
  readonly consultantName: string;
  readonly tonePreset: ConsultantTonePreset;
  readonly tone: string | null;
  readonly emojiPreference: ConsultantEmojiPreference;
  readonly guidelines: string | null;
};

export type ConsultantGlobalSettingsVersion = {
  readonly version: number;
  readonly enabled: boolean;
  readonly provider: ConsultantProviderId;
  readonly model: string;
  readonly consultantName: string;
  readonly tonePreset: ConsultantTonePreset;
  readonly tone: string | null;
  readonly emojiPreference: ConsultantEmojiPreference;
  readonly guidelines: string | null;
  readonly restoredFromVersion: number | null;
  readonly createdAt: string;
  readonly createdByName: string | null;
};

export type ConsultantGlobalSettingsVersionPage = {
  readonly data: readonly ConsultantGlobalSettingsVersion[];
  readonly pagination: {
    readonly limit: number;
    readonly offset: number;
    readonly total: number;
    readonly hasMore: boolean;
  };
};

export type ConsultantModelOption = {
  readonly id: string;
  readonly label: string;
};

export type ConsultantProviderOption = {
  readonly id: ConsultantProviderId;
  readonly label: string;
  readonly models: readonly ConsultantModelOption[];
};

export type ConsultantTonePresetOption = {
  readonly id: ConsultantTonePreset;
  readonly label: string;
};

export type ConsultantEmojiPreferenceOption = {
  readonly id: ConsultantEmojiPreference;
  readonly label: string;
};

export type ConsultantOptions = {
  readonly providers: readonly ConsultantProviderOption[];
  readonly tonePresets: readonly ConsultantTonePresetOption[];
  readonly emojiPreferences: readonly ConsultantEmojiPreferenceOption[];
};

export type ConsultantProviderCredentialSource = 'MANAGED' | 'ENV' | 'NONE';

export type ConsultantProviderStatus = {
  readonly provider: ConsultantProviderId;
  readonly configured: boolean;
  readonly source: ConsultantProviderCredentialSource;
  readonly displayHint: string | null;
  readonly configuredAt: string | null;
};

export type ConsultantKnowledgeEntry = {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly contentType: ConsultantKnowledgeContentType;
  readonly status: ConsultantKnowledgeStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type ConsultantKnowledgeDocumentProcessingStatus =
  | 'UPLOADED'
  | 'PROCESSING'
  | 'READY'
  | 'FAILED';

/** Metadados públicos de documento (sem storageKey/conteúdo/chunks). */
export type ConsultantKnowledgeDocument = {
  readonly id: string;
  readonly title: string;
  readonly originalFileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly status: ConsultantKnowledgeStatus;
  readonly processingStatus: ConsultantKnowledgeDocumentProcessingStatus;
  readonly chunkCount: number;
  readonly extractedCharCount: number;
  readonly processingErrorCode: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly processedAt: string | null;
};

export type CreateConsultantKnowledgeInput = {
  readonly title: string;
  readonly content: string;
  readonly contentType?: ConsultantKnowledgeContentType;
  readonly status?: ConsultantKnowledgeStatus;
};

export type UpdateConsultantKnowledgeInput = {
  readonly title?: string;
  readonly content?: string;
  readonly status?: ConsultantKnowledgeStatus;
};

export type UploadConsultantKnowledgeDocumentInput = {
  readonly file: File;
  readonly title?: string;
};

export type UpdateConsultantKnowledgeDocumentInput = {
  readonly title?: string;
  readonly status?: ConsultantKnowledgeStatus;
};

/** Limite alinhado ao backend F13.8.2A (5 MB). */
export const CONSULTANT_KNOWLEDGE_DOCUMENT_MAX_BYTES = 5 * 1024 * 1024;

export const CONSULTANT_KNOWLEDGE_DOCUMENT_ACCEPT = '.md,.pdf' as const;

export const CONSULTANT_FIELD_LIMITS = {
  consultantName: 40,
  businessSegment: 120,
  businessDescription: 2_000,
  adminPrompt: 4_000,
  guidelines: 4_000,
  tone: 500,
  knowledgeTitle: 200,
  knowledgeContent: 8_000,
} as const;

export type ConsultantErrorDetail = {
  readonly field: string;
  readonly issue: string;
};

export type ConsultantRequestFailureKind =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'validation'
  | 'bad_request'
  | 'unavailable';

export class ConsultantRequestError extends Error {
  readonly kind: ConsultantRequestFailureKind;
  readonly details?: ReadonlyArray<ConsultantErrorDetail>;
  readonly requestId?: string;
  readonly httpStatus?: number;
  readonly code?: string;

  constructor(
    kind: ConsultantRequestFailureKind,
    message: string,
    options?: {
      readonly details?: ReadonlyArray<ConsultantErrorDetail>;
      readonly requestId?: string;
      readonly httpStatus?: number;
      readonly code?: string;
      readonly cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ConsultantRequestError';
    this.kind = kind;
    this.details = options?.details;
    this.requestId = options?.requestId;
    this.httpStatus = options?.httpStatus;
    this.code = options?.code;
  }
}
