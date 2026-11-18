/**
 * ADR-052 — configuração global do Consultor: resolução efetiva única.
 */
import { describe, expect, it } from 'vitest';

import {
  CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS,
  resolveEffectiveConsultantConfig,
  sanitizeCompanyNameForContext,
  type GlobalConsultantSettings,
} from '../src/modules/advisor/domain/effective-consultant-config.js';
import { createEffectiveConsultantConfigResolver } from '../src/modules/advisor/services/effective-consultant-config.service.js';

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const global = (overrides: Partial<GlobalConsultantSettings> = {}): GlobalConsultantSettings => ({
  ...CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS,
  version: 3,
  ...overrides,
});

describe('resolveEffectiveConsultantConfig', () => {
  it('defaults do código = configuração aprovada (OPENAI · gpt-5.4-mini · Alfred · CONSULTIVO · MODERATE)', () => {
    expect(CODE_DEFAULT_GLOBAL_CONSULTANT_SETTINGS).toEqual({
      version: null,
      enabled: true,
      provider: 'OPENAI',
      model: 'gpt-5.4-mini',
      consultantName: 'Alfred',
      tonePreset: 'CONSULTIVO',
      tone: null,
      emojiPreference: 'MODERATE',
      guidelines: null,
    });
  });

  it('sem global persistida e sem linha do tenant: chat ativo com defaults, proatividade desligada', () => {
    const effective = resolveEffectiveConsultantConfig({
      tenantId: TENANT,
      companyName: 'Agência Blooty',
      global: null,
      tenant: null,
    });
    expect(effective).toMatchObject({
      tenantId: TENANT,
      status: 'ACTIVE',
      disabledReason: null,
      provider: 'OPENAI',
      model: 'gpt-5.4-mini',
      consultantName: 'Alfred',
      tonePreset: 'CONSULTIVO',
      emojiPreference: 'MODERATE',
      companyName: 'Agência Blooty',
      proactiveEnabled: false,
      consultantEnabled: true,
      settingsVersion: null,
      hasTenantComplements: false,
      businessSegment: null,
      adminPrompt: null,
    });
  });

  it('complementos do tenant são preservados e identidade/modelo vêm sempre do global', () => {
    const effective = resolveEffectiveConsultantConfig({
      tenantId: TENANT,
      companyName: 'Clinica Life',
      global: global({ consultantName: 'Bruna', model: 'gpt-4o-mini' }),
      tenant: {
        consultantEnabled: true,
        proactiveEnabled: true,
        businessSegment: 'Clinica de Fono',
        businessDescription: 'Atendimento infantil e adulto',
        adminPrompt: 'Priorize fluxo de caixa nas análises.',
      },
    });
    expect(effective).toMatchObject({
      consultantName: 'Bruna',
      model: 'gpt-4o-mini',
      businessSegment: 'Clinica de Fono',
      businessDescription: 'Atendimento infantil e adulto',
      adminPrompt: 'Priorize fluxo de caixa nas análises.',
      proactiveEnabled: true,
      settingsVersion: 3,
      hasTenantComplements: true,
    });
  });

  it('desligamento: tenant false → DISABLED/TENANT; global false prevalece (GLOBAL) e zera proatividade', () => {
    const tenantOff = resolveEffectiveConsultantConfig({
      tenantId: TENANT,
      companyName: 'X',
      global: global(),
      tenant: {
        consultantEnabled: false,
        proactiveEnabled: true,
        businessSegment: null,
        businessDescription: null,
        adminPrompt: null,
      },
    });
    expect(tenantOff).toMatchObject({ status: 'DISABLED', disabledReason: 'TENANT', proactiveEnabled: false });

    const globalOff = resolveEffectiveConsultantConfig({
      tenantId: TENANT,
      companyName: 'X',
      global: global({ enabled: false }),
      tenant: {
        consultantEnabled: true,
        proactiveEnabled: true,
        businessSegment: null,
        businessDescription: null,
        adminPrompt: null,
      },
    });
    expect(globalOff).toMatchObject({
      status: 'DISABLED',
      disabledReason: 'GLOBAL',
      consultantEnabled: true,
      globalEnabled: false,
      proactiveEnabled: false,
    });
  });

  it('modelo fora da allowlist cai no default do provider; tom só vale com PERSONALIZADO', () => {
    const effective = resolveEffectiveConsultantConfig({
      tenantId: TENANT,
      companyName: 'X',
      global: global({ provider: 'ANTHROPIC', model: 'modelo-removido', tone: 'ignorado' }),
      tenant: null,
    });
    expect(effective.model).toBe('claude-sonnet-5');
    expect(effective.tone).toBeNull();
    const custom = resolveEffectiveConsultantConfig({
      tenantId: TENANT,
      companyName: 'X',
      global: global({ tonePreset: 'PERSONALIZADO', tone: '  Tom próprio ' }),
      tenant: null,
    });
    expect(custom.tone).toBe('Tom próprio');
  });

  it('sanitiza o nome oficial da empresa (uma linha, sem controles, até 120)', () => {
    expect(sanitizeCompanyNameForContext('  Clinica\n Life\t\u0000 ')).toBe('Clinica Life');
    expect(sanitizeCompanyNameForContext('   ')).toBeNull();
    expect(sanitizeCompanyNameForContext('a'.repeat(300))).toHaveLength(120);
  });
});

describe('createEffectiveConsultantConfigResolver', () => {
  it('lê só o tenant pedido e devolve null para tenant inexistente', async () => {
    const asked: string[] = [];
    const resolver = createEffectiveConsultantConfigResolver({
      repository: {
        async findGlobal() {
          return null;
        },
        async findTenantDisplayName(tenantId) {
          asked.push(`name:${tenantId}`);
          return tenantId === TENANT ? 'Empresa A' : null;
        },
        async findTenantComplements(tenantId) {
          asked.push(`complements:${tenantId}`);
          return null;
        },
      },
    });
    expect((await resolver.resolve(TENANT))?.companyName).toBe('Empresa A');
    expect(await resolver.findSettingsByTenant(OTHER)).toBeNull();
    expect(asked).toEqual([`name:${TENANT}`, `complements:${TENANT}`, `name:${OTHER}`, `complements:${OTHER}`]);
  });
});
