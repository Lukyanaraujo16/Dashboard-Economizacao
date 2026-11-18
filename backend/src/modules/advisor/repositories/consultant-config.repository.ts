import type { PrismaClient } from '../../../generated/prisma/client.js';
import { AdvisorDomainError } from '../domain/advisor-domain-error.js';
import type {
  GlobalConsultantSettings,
  TenantConsultantComplements,
} from '../domain/effective-consultant-config.js';
import { assertAdvisorTenantId } from './assert-tenant-id.js';

const SINGLETON_KEY = 'default';

export type GlobalConsultantSettingsInput = Omit<GlobalConsultantSettings, 'version'>;

export type GlobalConsultantSettingsRecord = GlobalConsultantSettings & {
  readonly version: number;
  readonly updatedById: string | null;
  readonly updatedAt: Date;
};

export type GlobalConsultantSettingsVersionRecord = GlobalConsultantSettings & {
  readonly version: number;
  readonly restoredFromVersion: number | null;
  readonly createdById: string | null;
  readonly createdByName: string | null;
  readonly createdAt: Date;
};

export type TenantConsultantComplementsPatch = {
  readonly consultantEnabled?: boolean;
  readonly proactiveEnabled?: boolean;
  readonly businessSegment?: string | null;
  readonly businessDescription?: string | null;
  readonly adminPrompt?: string | null;
};

export type ConsultantConfigRepository = {
  findGlobal(): Promise<GlobalConsultantSettingsRecord | null>;
  /** Grava nova versão (atual + histórico) numa transação. */
  saveGlobal(input: {
    readonly settings: GlobalConsultantSettingsInput;
    readonly actorUserId: string;
    readonly restoredFromVersion?: number;
  }): Promise<GlobalConsultantSettingsRecord>;
  listVersions(input: {
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ readonly items: readonly GlobalConsultantSettingsVersionRecord[]; readonly total: number }>;
  findVersion(version: number): Promise<GlobalConsultantSettingsVersionRecord | null>;
  findTenantDisplayName(tenantId: string): Promise<string | null>;
  findTenantComplements(tenantId: string): Promise<TenantConsultantComplements | null>;
  /**
   * Cria/atualiza só complementos e interruptores. Colunas legadas (provider/model/nome/tom/emoji/status)
   * recebem uma sombra da configuração global para que um rollback de código continue funcional.
   */
  upsertTenantComplements(
    tenantId: string,
    patch: TenantConsultantComplementsPatch,
    legacyShadow: GlobalConsultantSettings,
  ): Promise<TenantConsultantComplements>;
};

type GlobalRow = {
  version: number;
  enabled: boolean;
  provider: GlobalConsultantSettings['provider'];
  model: string;
  consultantName: string;
  tonePreset: GlobalConsultantSettings['tonePreset'];
  tone: string | null;
  emojiPreference: GlobalConsultantSettings['emojiPreference'];
  guidelines: string | null;
};

function toGlobal(row: GlobalRow): GlobalConsultantSettings & { readonly version: number } {
  return {
    version: row.version,
    enabled: row.enabled,
    provider: row.provider,
    model: row.model,
    consultantName: row.consultantName,
    tonePreset: row.tonePreset,
    tone: row.tone,
    emojiPreference: row.emojiPreference,
    guidelines: row.guidelines,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

export function createConsultantConfigRepository(prisma: PrismaClient): ConsultantConfigRepository {
  return {
    async findGlobal() {
      const row = await prisma.aiPlatformConsultantSettings.findUnique({
        where: { singletonKey: SINGLETON_KEY },
      });
      if (row === null) {
        return null;
      }
      return { ...toGlobal(row), updatedById: row.updatedById, updatedAt: row.updatedAt };
    },

    async saveGlobal({ settings, actorUserId, restoredFromVersion }) {
      try {
        return await prisma.$transaction(async (tx) => {
          const [current, latest] = await Promise.all([
            tx.aiPlatformConsultantSettings.findUnique({ where: { singletonKey: SINGLETON_KEY } }),
            tx.aiPlatformConsultantSettingsVersion.aggregate({ _max: { version: true } }),
          ]);
          const version = Math.max(current?.version ?? 0, latest._max.version ?? 0) + 1;
          const data = {
            version,
            enabled: settings.enabled,
            provider: settings.provider,
            model: settings.model,
            consultantName: settings.consultantName,
            tonePreset: settings.tonePreset,
            tone: settings.tone,
            emojiPreference: settings.emojiPreference,
            guidelines: settings.guidelines,
          };
          await tx.aiPlatformConsultantSettingsVersion.create({
            data: {
              ...data,
              restoredFromVersion: restoredFromVersion ?? null,
              createdById: actorUserId,
            },
          });
          const saved =
            current === null
              ? await tx.aiPlatformConsultantSettings.create({
                  data: { ...data, singletonKey: SINGLETON_KEY, updatedById: actorUserId },
                })
              : await tx.aiPlatformConsultantSettings.update({
                  // version no where: gravação concorrente perde em vez de sobrescrever.
                  where: { singletonKey: SINGLETON_KEY, version: current.version },
                  data: { ...data, updatedById: actorUserId },
                });
          return { ...toGlobal(saved), updatedById: saved.updatedById, updatedAt: saved.updatedAt };
        });
      } catch (error) {
        if (isUniqueViolation(error) || (error as { code?: string })?.code === 'P2025') {
          throw new AdvisorDomainError(
            'CONSULTANT_GLOBAL_SETTINGS_CONFLICT',
            'A configuração global foi alterada por outra pessoa. Recarregue e tente novamente.',
          );
        }
        throw error;
      }
    },

    async listVersions({ limit, offset }) {
      const [rows, total] = await prisma.$transaction([
        prisma.aiPlatformConsultantSettingsVersion.findMany({
          orderBy: { version: 'desc' },
          take: limit,
          skip: offset,
          include: { createdBy: { select: { name: true } } },
        }),
        prisma.aiPlatformConsultantSettingsVersion.count(),
      ]);
      return {
        items: rows.map((row) => ({
          ...toGlobal(row),
          restoredFromVersion: row.restoredFromVersion,
          createdById: row.createdById,
          createdByName: row.createdBy?.name ?? null,
          createdAt: row.createdAt,
        })),
        total,
      };
    },

    async findVersion(version) {
      const row = await prisma.aiPlatformConsultantSettingsVersion.findUnique({
        where: { version },
        include: { createdBy: { select: { name: true } } },
      });
      if (row === null) {
        return null;
      }
      return {
        ...toGlobal(row),
        restoredFromVersion: row.restoredFromVersion,
        createdById: row.createdById,
        createdByName: row.createdBy?.name ?? null,
        createdAt: row.createdAt,
      };
    },

    async findTenantDisplayName(tenantId) {
      assertAdvisorTenantId(tenantId);
      const tenant = await prisma.tenant.findUnique({
        where: { id: tenantId },
        select: { displayName: true },
      });
      return tenant?.displayName ?? null;
    },

    async findTenantComplements(tenantId) {
      assertAdvisorTenantId(tenantId);
      const row = await prisma.aiTenantSettings.findUnique({
        where: { tenantId },
        select: {
          consultantEnabled: true,
          proactiveEnabled: true,
          businessSegment: true,
          businessDescription: true,
          adminPrompt: true,
        },
      });
      return row;
    },

    async upsertTenantComplements(tenantId, patch, legacyShadow) {
      assertAdvisorTenantId(tenantId);
      const select = {
        consultantEnabled: true,
        proactiveEnabled: true,
        businessSegment: true,
        businessDescription: true,
        adminPrompt: true,
      } as const;
      const legacyStatus = (enabled: boolean): 'ACTIVE' | 'DISABLED' =>
        enabled ? 'ACTIVE' : 'DISABLED';
      const consultantEnabled = patch.consultantEnabled ?? true;
      return prisma.aiTenantSettings.upsert({
        where: { tenantId },
        create: {
          tenantId,
          provider: legacyShadow.provider,
          model: legacyShadow.model,
          consultantName: legacyShadow.consultantName,
          tonePreset: legacyShadow.tonePreset,
          tone: legacyShadow.tone,
          emojiPreference: legacyShadow.emojiPreference,
          status: legacyStatus(consultantEnabled),
          consultantEnabled,
          proactiveEnabled: patch.proactiveEnabled ?? false,
          businessSegment: patch.businessSegment ?? null,
          businessDescription: patch.businessDescription ?? null,
          adminPrompt: patch.adminPrompt ?? null,
        },
        update: {
          ...(patch.consultantEnabled !== undefined
            ? {
                consultantEnabled: patch.consultantEnabled,
                status: legacyStatus(patch.consultantEnabled),
              }
            : {}),
          ...(patch.proactiveEnabled !== undefined ? { proactiveEnabled: patch.proactiveEnabled } : {}),
          ...(patch.businessSegment !== undefined ? { businessSegment: patch.businessSegment } : {}),
          ...(patch.businessDescription !== undefined
            ? { businessDescription: patch.businessDescription }
            : {}),
          ...(patch.adminPrompt !== undefined ? { adminPrompt: patch.adminPrompt } : {}),
        },
        select,
      });
    },
  };
}
