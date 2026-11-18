import { AI_PROVIDER_MODEL_CATALOG } from '../domain/ai-provider-models.js';
import { toPublicEmojiPreferenceOptions } from '../domain/emoji-preference.js';
import { toPublicTonePresetOptions } from '../domain/tone-presets.js';
import type {
  EffectiveConsultantConfig,
  GlobalConsultantSettings,
} from '../domain/effective-consultant-config.js';
import type {
  AiKnowledgeDocumentRecord,
  AiKnowledgeEntryRecord,
  AiProviderId,
} from '../domain/types.js';
import type { GlobalConsultantSettingsVersionRecord } from '../repositories/consultant-config.repository.js';
import type {
  PublicAdminConsultantGlobalSettings,
  PublicAdminConsultantGlobalVersion,
  PublicAdminConsultantSettings,
  PublicConsultantOptions,
  PublicKnowledgeDocument,
  PublicKnowledgeEntry,
} from './public-dtos.js';

function providerLabel(id: AiProviderId): string {
  switch (id) {
    case 'OPENAI':
      return 'OpenAI';
    case 'ANTHROPIC':
      return 'Anthropic';
  }
}

export function toPublicAdminConsultantSettings(
  effective: EffectiveConsultantConfig,
): PublicAdminConsultantSettings {
  return {
    configured: true,
    status: effective.status,
    disabledReason: effective.disabledReason,
    companyName: effective.companyName,
    consultantEnabled: effective.consultantEnabled,
    proactiveEnabled: effective.proactiveRequested,
    proactiveEffective: effective.proactiveEnabled,
    hasTenantComplements: effective.hasTenantComplements,
    settingsVersion: effective.settingsVersion,
    provider: effective.provider,
    model: effective.model,
    consultantName: effective.consultantName,
    businessSegment: effective.businessSegment,
    businessDescription: effective.businessDescription,
    adminPrompt: effective.adminPrompt,
    tonePreset: effective.tonePreset,
    tone: effective.tone,
    emojiPreference: effective.emojiPreference,
    globalEnabled: effective.globalEnabled,
    updatedAt: null,
  };
}

export function toPublicGlobalSettings(
  settings: GlobalConsultantSettings,
  updatedAt: Date | null,
): PublicAdminConsultantGlobalSettings {
  return {
    version: settings.version,
    enabled: settings.enabled,
    provider: settings.provider,
    model: settings.model,
    consultantName: settings.consultantName,
    tonePreset: settings.tonePreset,
    tone: settings.tone,
    emojiPreference: settings.emojiPreference,
    guidelines: settings.guidelines,
    updatedAt: updatedAt === null ? null : updatedAt.toISOString(),
  };
}

export function toPublicGlobalVersion(
  record: GlobalConsultantSettingsVersionRecord,
): PublicAdminConsultantGlobalVersion {
  return {
    version: record.version,
    enabled: record.enabled,
    provider: record.provider,
    model: record.model,
    consultantName: record.consultantName,
    tonePreset: record.tonePreset,
    tone: record.tone,
    emojiPreference: record.emojiPreference,
    guidelines: record.guidelines,
    restoredFromVersion: record.restoredFromVersion,
    createdAt: record.createdAt.toISOString(),
    createdByName: record.createdByName,
  };
}

export function toPublicConsultantOptions(): PublicConsultantOptions {
  return {
    providers: (Object.keys(AI_PROVIDER_MODEL_CATALOG) as AiProviderId[]).map((id) => ({
      id,
      label: providerLabel(id),
      models: AI_PROVIDER_MODEL_CATALOG[id].models.map((modelId) => ({
        id: modelId,
        label: modelId,
      })),
    })),
    tonePresets: toPublicTonePresetOptions(),
    emojiPreferences: toPublicEmojiPreferenceOptions(),
  };
}

export function toPublicKnowledgeEntry(record: AiKnowledgeEntryRecord): PublicKnowledgeEntry {
  return {
    id: record.id,
    title: record.title,
    content: record.content,
    contentType: 'TEXT',
    status: record.status,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function toPublicKnowledgeDocument(
  record: AiKnowledgeDocumentRecord,
): PublicKnowledgeDocument {
  return {
    id: record.id,
    title: record.title,
    originalFileName: record.originalFileName,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    status: record.status,
    processingStatus: record.processingStatus,
    chunkCount: record.chunkCount,
    extractedCharCount: record.extractedCharCount,
    processingErrorCode: record.processingErrorCode,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    processedAt: record.processedAt === null ? null : record.processedAt.toISOString(),
  };
}
