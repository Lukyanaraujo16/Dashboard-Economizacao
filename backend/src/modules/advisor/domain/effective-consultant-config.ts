import { defaultModelForProvider, isAllowedAiModel } from './ai-provider-models.js';
import type {
  AiConsultantStatus,
  AiEmojiPreference,
  AiProviderId,
  AiTonePreset,
} from './types.js';

/**
 * Configuração global do Consultor (identidade, modelo, tom). Uma só para todos os tenants.
 * version = null quando ainda não existe linha persistida (defaults do código).
 */
export type GlobalConsultantSettings = {
  readonly version: number | null;
  readonly enabled: boolean;
  readonly provider: AiProviderId;
  readonly model: string;
  readonly consultantName: string;
  readonly tonePreset: AiTonePreset;
  readonly tone: string | null;
  readonly emojiPreference: AiEmojiPreference;
  readonly guidelines: string | null;
};

/** Defaults seguros do código. Iguais à versão 1 aprovada (migration 20261117120000). */
export const CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS: GlobalConsultantSettings = {
  version: null,
  enabled: true,
  provider: 'OPENAI',
  model: 'gpt-5.4-mini',
  consultantName: 'Alfred',
  tonePreset: 'CONSULTIVO',
  tone: null,
  emojiPreference: 'MODERATE',
  guidelines: null,
};

/** Complementos opcionais por tenant. Nunca carregam identidade, modelo ou tom. */
export type TenantConsultantComplements = {
  readonly consultantEnabled: boolean;
  readonly proactiveEnabled: boolean;
  readonly businessSegment: string | null;
  readonly businessDescription: string | null;
  readonly adminPrompt: string | null;
};

export type ConsultantDisabledReason = 'GLOBAL' | 'TENANT';

/**
 * Visão de configuração lida pelos consumidores (chat, status, contexto, narração).
 * Campos opcionais aceitam fakes legados de AiTenantSettingsRecord nos testes;
 * o resolvedor real sempre preenche todos.
 */
export type ConsultantSettingsView = {
  readonly tenantId: string;
  readonly status: AiConsultantStatus;
  readonly provider: AiProviderId;
  readonly model: string;
  readonly consultantName: string | null;
  readonly tonePreset: AiTonePreset;
  readonly tone: string | null;
  readonly emojiPreference: AiEmojiPreference;
  readonly businessSegment: string | null;
  readonly businessDescription: string | null;
  readonly adminPrompt: string | null;
  readonly companyName?: string | null;
  readonly guidelines?: string | null;
  readonly proactiveEnabled?: boolean;
  readonly settingsVersion?: number | null;
};

export type ConsultantSettingsSource = {
  findSettingsByTenant(tenantId: string): Promise<ConsultantSettingsView | null>;
};

export type EffectiveConsultantConfig = ConsultantSettingsView & {
  readonly consultantName: string;
  readonly companyName: string | null;
  readonly guidelines: string | null;
  readonly proactiveEnabled: boolean;
  readonly settingsVersion: number | null;
  readonly disabledReason: ConsultantDisabledReason | null;
  /** Interruptor da empresa (independe do global). */
  readonly consultantEnabled: boolean;
  /** Escolha gravada pela empresa para proatividade (o efetivo é proactiveEnabled). */
  readonly proactiveRequested: boolean;
  /** Global habilitado. */
  readonly globalEnabled: boolean;
  /** true quando existe linha de complementos para o tenant. */
  readonly hasTenantComplements: boolean;
};

export const COMPANY_NAME_CONTEXT_MAX_LENGTH = 120;

/** Nome da empresa vira dado de uma linha: sem quebras/controles, tamanho limitado. */
export function sanitizeCompanyNameForContext(value: string | null | undefined): string | null {
  if (value == null) {
    return null;
  }
  let cleaned = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    cleaned += code < 32 || code === 127 ? ' ' : char;
  }
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) {
    return null;
  }
  return cleaned.slice(0, COMPANY_NAME_CONTEXT_MAX_LENGTH);
}

function blankToNull(value: string | null | undefined): string | null {
  if (value == null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Resolução única da configuração efetiva do Consultor.
 * Ordem: defaults do código → global persistida → contexto automático do tenant →
 * complementos do tenant → desligamento por empresa. Global desligado prevalece.
 * Proatividade só com linha explícita do tenant (ausência = desligada).
 */
export function resolveEffectiveConsultantConfig(input: {
  readonly tenantId: string;
  readonly companyName: string | null;
  readonly global: GlobalConsultantSettings | null;
  readonly tenant: TenantConsultantComplements | null;
}): EffectiveConsultantConfig {
  const global = input.global ?? CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS;
  const model = isAllowedAiModel(global.provider, global.model)
    ? global.model.trim()
    : defaultModelForProvider(global.provider);
  const consultantName =
    blankToNull(global.consultantName) ?? CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS.consultantName;
  const tenantEnabled = input.tenant?.consultantEnabled ?? true;
  const disabledReason: ConsultantDisabledReason | null = !global.enabled
    ? 'GLOBAL'
    : !tenantEnabled
      ? 'TENANT'
      : null;
  const status: AiConsultantStatus = disabledReason === null ? 'ACTIVE' : 'DISABLED';

  return {
    tenantId: input.tenantId,
    status,
    disabledReason,
    consultantEnabled: tenantEnabled,
    proactiveRequested: input.tenant?.proactiveEnabled ?? false,
    globalEnabled: global.enabled,
    provider: global.provider,
    model,
    consultantName,
    tonePreset: global.tonePreset,
    tone: global.tonePreset === 'PERSONALIZADO' ? blankToNull(global.tone) : null,
    emojiPreference: global.emojiPreference,
    guidelines: blankToNull(global.guidelines),
    companyName: sanitizeCompanyNameForContext(input.companyName),
    businessSegment: blankToNull(input.tenant?.businessSegment),
    businessDescription: blankToNull(input.tenant?.businessDescription),
    adminPrompt: blankToNull(input.tenant?.adminPrompt),
    proactiveEnabled: status === 'ACTIVE' && (input.tenant?.proactiveEnabled ?? false),
    settingsVersion: global.version,
    hasTenantComplements: input.tenant !== null,
  };
}
