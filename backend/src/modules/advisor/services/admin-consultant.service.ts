import { ConflictError, NotFoundError } from '../../../shared/errors/application-error.js';
import type { TenantRepository } from '../../tenant/repositories/tenant.repository.js';
import { consultantActivationBlockedReason } from '../domain/consultant-activation.js';
import {
  CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS,
  type GlobalConsultantSettings,
} from '../domain/effective-consultant-config.js';
import type {
  AiProviderId,
  CreateAiKnowledgeEntryInput,
  UpdateAiKnowledgeEntryInput,
} from '../domain/types.js';
import type { AdvisorKnowledgeRepository } from '../repositories/advisor-knowledge.repository.js';
import type {
  ConsultantConfigRepository,
  GlobalConsultantSettingsInput,
} from '../repositories/consultant-config.repository.js';
import type {
  PutAdminConsultantGlobalBody,
  PutAdminTenantConsultantBody,
} from '../http/admin-consultant.schemas.js';
import type {
  PublicAdminConsultantGlobalSettings,
  PublicAdminConsultantGlobalVersion,
  PublicAdminConsultantSettings,
  PublicConsultantOptions,
  PublicKnowledgeEntry,
} from '../http/public-dtos.js';
import {
  toPublicAdminConsultantSettings,
  toPublicConsultantOptions,
  toPublicGlobalSettings,
  toPublicGlobalVersion,
  toPublicKnowledgeEntry,
} from '../http/to-public-admin-consultant.js';
import type { EffectiveConsultantConfigResolver } from './effective-consultant-config.service.js';
import { withAdvisorDomainError } from './map-advisor-http-error.js';

/** Antes/depois de uma alteração global, sem textos longos (guidelines/tone só como "alterado"). */
export type GlobalSettingsChange = {
  readonly fromVersion: number | null;
  readonly toVersion: number;
  readonly restoredFromVersion: number | null;
  readonly changedFields: readonly string[];
  readonly before: Record<string, string | boolean | null>;
  readonly after: Record<string, string | boolean | null>;
};

/** Mudança nos complementos/interruptores de uma empresa. */
export type TenantConsultantChange = {
  readonly changedFields: readonly string[];
  readonly before: { readonly consultantEnabled: boolean; readonly proactiveEnabled: boolean };
  readonly after: { readonly consultantEnabled: boolean; readonly proactiveEnabled: boolean };
};

export type AdminConsultantService = {
  listOptions(): PublicConsultantOptions;
  getGlobalSettings(): Promise<PublicAdminConsultantGlobalSettings>;
  updateGlobalSettings(
    input: PutAdminConsultantGlobalBody,
    actorUserId: string,
  ): Promise<{ readonly settings: PublicAdminConsultantGlobalSettings; readonly change: GlobalSettingsChange }>;
  listGlobalVersions(query: { readonly limit: number; readonly offset: number }): Promise<{
    readonly data: readonly PublicAdminConsultantGlobalVersion[];
    readonly pagination: {
      readonly limit: number;
      readonly offset: number;
      readonly total: number;
      readonly hasMore: boolean;
    };
  }>;
  restoreGlobalVersion(
    version: number,
    actorUserId: string,
  ): Promise<{ readonly settings: PublicAdminConsultantGlobalSettings; readonly change: GlobalSettingsChange }>;
  getSettings(tenantId: string): Promise<PublicAdminConsultantSettings>;
  updateTenantSettings(
    tenantId: string,
    input: PutAdminTenantConsultantBody,
  ): Promise<{ readonly settings: PublicAdminConsultantSettings; readonly change: TenantConsultantChange }>;
  listKnowledge(tenantId: string): Promise<readonly PublicKnowledgeEntry[]>;
  createKnowledge(
    tenantId: string,
    input: Omit<CreateAiKnowledgeEntryInput, 'createdById'>,
    createdById: string,
  ): Promise<PublicKnowledgeEntry>;
  updateKnowledge(
    tenantId: string,
    entryId: string,
    input: UpdateAiKnowledgeEntryInput,
  ): Promise<PublicKnowledgeEntry>;
  deleteKnowledge(tenantId: string, entryId: string): Promise<void>;
};

const AUDITED_SCALAR_FIELDS = [
  'enabled',
  'provider',
  'model',
  'consultantName',
  'tonePreset',
  'emojiPreference',
] as const;
const AUDITED_TEXT_FIELDS = ['tone', 'guidelines'] as const;

function describeGlobalChange(
  before: GlobalConsultantSettings,
  after: GlobalConsultantSettings & { readonly version: number },
  restoredFromVersion: number | null,
): GlobalSettingsChange {
  const changedFields: string[] = [];
  const beforeOut: Record<string, string | boolean | null> = {};
  const afterOut: Record<string, string | boolean | null> = {};
  for (const field of AUDITED_SCALAR_FIELDS) {
    if (before[field] !== after[field]) {
      changedFields.push(field);
      beforeOut[field] = before[field];
      afterOut[field] = after[field];
    }
  }
  for (const field of AUDITED_TEXT_FIELDS) {
    if ((before[field] ?? null) !== (after[field] ?? null)) {
      changedFields.push(field);
    }
  }
  return {
    fromVersion: before.version,
    toVersion: after.version,
    restoredFromVersion,
    changedFields,
    before: beforeOut,
    after: afterOut,
  };
}

export function createAdminConsultantService(deps: {
  readonly tenants: TenantRepository;
  readonly config: ConsultantConfigRepository;
  readonly resolver: Pick<EffectiveConsultantConfigResolver, 'resolve'>;
  readonly knowledge: AdvisorKnowledgeRepository;
  readonly nodeEnv?: string;
  readonly resolveProviderApiKey?: (provider: AiProviderId) => Promise<string | null>;
}): AdminConsultantService {
  async function requireTenant(tenantId: string): Promise<void> {
    const tenant = await deps.tenants.findById(tenantId);
    if (!tenant) {
      throw new NotFoundError('Empresa não encontrada.');
    }
  }

  async function currentGlobal(): Promise<{
    readonly settings: GlobalConsultantSettings;
    readonly updatedAt: Date | null;
  }> {
    const stored = await deps.config.findGlobal();
    return stored === null
      ? { settings: CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS, updatedAt: null }
      : { settings: stored, updatedAt: stored.updatedAt };
  }

  /** Global habilitado exige credencial do provider (fora de NODE_ENV=test). */
  async function assertActivatable(settings: GlobalConsultantSettingsInput): Promise<void> {
    if (!settings.enabled) {
      return;
    }
    const key = deps.resolveProviderApiKey ? await deps.resolveProviderApiKey(settings.provider) : null;
    const blocked = consultantActivationBlockedReason({
      status: 'ACTIVE',
      provider: settings.provider,
      credentialAvailable: key !== null && key.trim().length > 0,
      nodeEnv: deps.nodeEnv ?? process.env.NODE_ENV ?? 'development',
    });
    if (blocked) {
      throw new ConflictError(blocked);
    }
  }

  async function saveGlobal(
    settings: GlobalConsultantSettingsInput,
    actorUserId: string,
    restoredFromVersion: number | null,
  ) {
    return withAdvisorDomainError(async () => {
      await assertActivatable(settings);
      const before = await currentGlobal();
      const saved = await deps.config.saveGlobal({
        settings,
        actorUserId,
        ...(restoredFromVersion !== null ? { restoredFromVersion } : {}),
      });
      return {
        settings: toPublicGlobalSettings(saved, saved.updatedAt),
        change: describeGlobalChange(before.settings, saved, restoredFromVersion),
      };
    });
  }

  async function effectiveFor(tenantId: string): Promise<PublicAdminConsultantSettings> {
    const effective = await deps.resolver.resolve(tenantId);
    if (effective === null) {
      throw new NotFoundError('Empresa não encontrada.');
    }
    return toPublicAdminConsultantSettings(effective);
  }

  return {
    listOptions() {
      return toPublicConsultantOptions();
    },

    async getGlobalSettings() {
      const current = await currentGlobal();
      return toPublicGlobalSettings(current.settings, current.updatedAt);
    },

    async updateGlobalSettings(input, actorUserId) {
      return saveGlobal(input, actorUserId, null);
    },

    async listGlobalVersions(query) {
      const { items, total } = await deps.config.listVersions(query);
      return {
        data: items.map(toPublicGlobalVersion),
        pagination: {
          limit: query.limit,
          offset: query.offset,
          total,
          hasMore: query.offset + items.length < total,
        },
      };
    },

    async restoreGlobalVersion(version, actorUserId) {
      const target = await deps.config.findVersion(version);
      if (target === null) {
        throw new NotFoundError('Versão da configuração global não encontrada.');
      }
      return saveGlobal(
        {
          enabled: target.enabled,
          provider: target.provider,
          model: target.model,
          consultantName: target.consultantName,
          tonePreset: target.tonePreset,
          tone: target.tone,
          emojiPreference: target.emojiPreference,
          guidelines: target.guidelines,
        },
        actorUserId,
        version,
      );
    },

    async getSettings(tenantId) {
      await requireTenant(tenantId);
      return withAdvisorDomainError(() => effectiveFor(tenantId));
    },

    async updateTenantSettings(tenantId, input) {
      await requireTenant(tenantId);
      return withAdvisorDomainError(async () => {
        const [previous, global] = await Promise.all([
          deps.config.findTenantComplements(tenantId),
          currentGlobal(),
        ]);
        const before = {
          consultantEnabled: previous?.consultantEnabled ?? true,
          proactiveEnabled: previous?.proactiveEnabled ?? false,
        };
        const saved = await deps.config.upsertTenantComplements(tenantId, input, global.settings);
        return {
          settings: await effectiveFor(tenantId),
          change: {
            changedFields: Object.keys(input),
            before,
            after: {
              consultantEnabled: saved.consultantEnabled,
              proactiveEnabled: saved.proactiveEnabled,
            },
          },
        };
      });
    },

    async listKnowledge(tenantId) {
      await requireTenant(tenantId);
      return withAdvisorDomainError(async () => {
        const entries = await deps.knowledge.listKnowledge(tenantId);
        return entries.map(toPublicKnowledgeEntry);
      });
    },

    async createKnowledge(tenantId, input, createdById) {
      await requireTenant(tenantId);
      return withAdvisorDomainError(async () => {
        const entry = await deps.knowledge.createKnowledge(tenantId, {
          ...input,
          createdById,
        });
        return toPublicKnowledgeEntry(entry);
      });
    },

    async updateKnowledge(tenantId, entryId, input) {
      await requireTenant(tenantId);
      return withAdvisorDomainError(async () => {
        const existing = await deps.knowledge.findKnowledgeById(tenantId, entryId);
        if (existing === null) {
          throw new NotFoundError('Entrada de conhecimento não encontrada neste tenant.');
        }
        const entry = await deps.knowledge.updateKnowledge(tenantId, entryId, input);
        return toPublicKnowledgeEntry(entry);
      });
    },

    async deleteKnowledge(tenantId, entryId) {
      await requireTenant(tenantId);
      return withAdvisorDomainError(async () => {
        const existing = await deps.knowledge.findKnowledgeById(tenantId, entryId);
        if (existing === null) {
          throw new NotFoundError('Entrada de conhecimento não encontrada neste tenant.');
        }
        await deps.knowledge.deleteKnowledge(tenantId, entryId);
      });
    },
  };
}
