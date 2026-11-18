import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS,
  type GlobalConsultantSettings,
} from '../../src/modules/advisor/domain/effective-consultant-config.js';
import { createConsultantConfigRepository } from '../../src/modules/advisor/repositories/consultant-config.repository.js';

/**
 * Semeia o Consultor no modelo global (pós-ADR-052): complementos/interruptores por empresa
 * e configuração global versionada. Provider/model/nome/tom não existem mais por empresa.
 */
export function createTestConsultantSettings(prisma: PrismaClient) {
  const repository = createConsultantConfigRepository(prisma);
  return {
    repository,
    async setTenant(
      tenantId: string,
      input: {
        readonly consultantEnabled?: boolean;
        readonly proactiveEnabled?: boolean;
        readonly businessSegment?: string | null;
        readonly businessDescription?: string | null;
        readonly adminPrompt?: string | null;
      },
    ) {
      return repository.upsertTenantComplements(tenantId, input, CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS);
    },
    async setGlobal(actorUserId: string, overrides: Partial<Omit<GlobalConsultantSettings, 'version'>>) {
      const defaults: Omit<GlobalConsultantSettings, 'version'> = {
        enabled: CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS.enabled,
        provider: CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS.provider,
        model: CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS.model,
        consultantName: CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS.consultantName,
        tonePreset: CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS.tonePreset,
        tone: CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS.tone,
        emojiPreference: CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS.emojiPreference,
        guidelines: CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS.guidelines,
      };
      return repository.saveGlobal({ settings: { ...defaults, ...overrides }, actorUserId });
    },
  };
}
