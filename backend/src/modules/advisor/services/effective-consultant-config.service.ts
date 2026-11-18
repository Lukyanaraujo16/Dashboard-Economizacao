import {
  resolveEffectiveConsultantConfig,
  type ConsultantSettingsSource,
  type EffectiveConsultantConfig,
} from '../domain/effective-consultant-config.js';
import type { ConsultantConfigRepository } from '../repositories/consultant-config.repository.js';
import { assertAdvisorTenantId } from '../repositories/assert-tenant-id.js';

export type EffectiveConsultantConfigResolver = ConsultantSettingsSource & {
  /** null somente quando o tenant não existe. */
  resolve(tenantId: string): Promise<EffectiveConsultantConfig | null>;
  findSettingsByTenant(tenantId: string): Promise<EffectiveConsultantConfig | null>;
};

/**
 * Fonte única da configuração efetiva do Consultor (chat, status, contexto, narração, admin).
 * tenantId vem sempre do runtime/rota autenticada; nunca do modelo nem do texto da pergunta.
 */
export function createEffectiveConsultantConfigResolver(deps: {
  readonly repository: Pick<
    ConsultantConfigRepository,
    'findGlobal' | 'findTenantComplements' | 'findTenantDisplayName'
  >;
}): EffectiveConsultantConfigResolver {
  async function resolve(tenantId: string): Promise<EffectiveConsultantConfig | null> {
    assertAdvisorTenantId(tenantId);
    const id = tenantId.trim();
    const [companyName, global, tenant] = await Promise.all([
      deps.repository.findTenantDisplayName(id),
      deps.repository.findGlobal(),
      deps.repository.findTenantComplements(id),
    ]);
    if (companyName === null) {
      return null;
    }
    return resolveEffectiveConsultantConfig({ tenantId: id, companyName, global, tenant });
  }

  return { resolve, findSettingsByTenant: resolve };
}
