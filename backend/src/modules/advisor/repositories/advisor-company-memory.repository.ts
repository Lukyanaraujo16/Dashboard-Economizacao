import type { PrismaClient } from '../../../generated/prisma/client.js';
import type { AdvisorCompanyMemoryRecord, AdvisorCompanyMemoryStore } from '../domain/advisor-company-memory.js';
import { ADVISOR_COMPANY_MEMORY_MAX_FACTS } from '../domain/advisor-company-memory.js';
import { assertAdvisorTenantId } from './assert-tenant-id.js';

/** Memória do Consultor por tenant. Toda leitura/escrita filtra pelo tenant do runtime. */
export function createAdvisorCompanyMemoryRepository(prisma: PrismaClient): AdvisorCompanyMemoryStore {
  return {
    async list(tenantId) {
      assertAdvisorTenantId(tenantId);
      const rows = await prisma.aiCompanyMemory.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'asc' },
        take: ADVISOR_COMPANY_MEMORY_MAX_FACTS,
      });
      return rows.map(
        (row): AdvisorCompanyMemoryRecord => ({ id: row.id, content: row.content, createdAt: row.createdAt }),
      );
    },

    async add(tenantId, content) {
      assertAdvisorTenantId(tenantId);
      return prisma.$transaction(async (tx) => {
        // Teto por tenant: o fato mais antigo sai para o novo entrar.
        const existing = await tx.aiCompanyMemory.findMany({
          where: { tenantId },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        });
        const overflow = existing.length - ADVISOR_COMPANY_MEMORY_MAX_FACTS + 1;
        if (overflow > 0) {
          await tx.aiCompanyMemory.deleteMany({
            where: { tenantId, id: { in: existing.slice(0, overflow).map((row) => row.id) } },
          });
        }
        const row = await tx.aiCompanyMemory.create({ data: { tenantId, content } });
        return { id: row.id, content: row.content, createdAt: row.createdAt };
      });
    },

    async remove(tenantId, id) {
      assertAdvisorTenantId(tenantId);
      const result = await prisma.aiCompanyMemory.deleteMany({ where: { tenantId, id } });
      return result.count > 0;
    },
  };
}
