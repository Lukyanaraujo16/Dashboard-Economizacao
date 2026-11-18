'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';

import {
  defaultModelForProvider,
  getConsultantGlobalSettings,
  getConsultantOptions,
  isValidProviderModel,
  listConsultantGlobalVersions,
  modelsForProvider,
  restoreConsultantGlobalVersion,
  updateConsultantGlobalSettings,
} from '../../services/admin/consultant';
import {
  CONSULTANT_FIELD_LIMITS,
  ConsultantRequestError,
  type ConsultantEmojiPreference,
  type ConsultantGlobalSettings,
  type ConsultantGlobalSettingsVersion,
  type ConsultantOptions,
  type ConsultantProviderId,
  type ConsultantTonePreset,
} from '../../services/admin/consultant.types';
import {
  CONSULTANT_EMOJI_LABEL,
  CONSULTANT_PROVIDER_LABEL,
  CONSULTANT_TONE_LABEL,
  NativeSelect,
  NativeTextarea,
  SwitchField,
  emptyToNull,
  fieldErrorsFromDetails,
} from '../companies/consultant-controls';
import { StateWrapper } from '../financial/state-wrapper';
import { Badge, Button, FormField, Input, Typography } from '../ui';
import companyStyles from '../companies/companies.module.css';
import consultantStyles from '../companies/company-consultant.module.css';

type GlobalDraft = {
  readonly enabled: boolean;
  readonly provider: ConsultantProviderId;
  readonly model: string;
  readonly consultantName: string;
  readonly tonePreset: ConsultantTonePreset;
  readonly tone: string;
  readonly emojiPreference: ConsultantEmojiPreference;
  readonly guidelines: string;
};

type GlobalField =
  | 'enabled'
  | 'provider'
  | 'model'
  | 'consultantName'
  | 'tonePreset'
  | 'tone'
  | 'emojiPreference'
  | 'guidelines';

type FieldErrors = Partial<Record<GlobalField, string>>;

const CONSULTANT_NAME_PATTERN = /^[\p{L}\p{N} .'-]+$/u;

const FIELD_MESSAGES: Record<GlobalField, string> = {
  enabled: 'Valor inválido para o estado global.',
  provider: 'Selecione um motor de IA válido.',
  model: 'Selecione um modelo válido para o motor de IA.',
  consultantName: `Use até ${CONSULTANT_FIELD_LIMITS.consultantName} caracteres: letras, números, espaço, ponto, apóstrofo ou hífen.`,
  tonePreset: 'Selecione um tom válido.',
  tone: 'Descreva o tom personalizado.',
  emojiPreference: 'Selecione uma preferência de emojis válida.',
  guidelines: `As diretrizes podem ter até ${CONSULTANT_FIELD_LIMITS.guidelines} caracteres.`,
};

const VERSIONS_PAGE_SIZE = 20;

function draftFromSettings(settings: ConsultantGlobalSettings): GlobalDraft {
  return {
    enabled: settings.enabled,
    provider: settings.provider,
    model: settings.model,
    consultantName: settings.consultantName,
    tonePreset: settings.tonePreset,
    tone: settings.tone ?? '',
    emojiPreference: settings.emojiPreference,
    guidelines: settings.guidelines ?? '',
  };
}

function validateDraft(draft: GlobalDraft, options: ConsultantOptions): FieldErrors {
  const errors: FieldErrors = {};
  const name = draft.consultantName.trim();
  if (
    name.length === 0 ||
    name.length > CONSULTANT_FIELD_LIMITS.consultantName ||
    !CONSULTANT_NAME_PATTERN.test(name)
  ) {
    errors.consultantName = FIELD_MESSAGES.consultantName;
  }
  if (!isValidProviderModel(options, draft.provider, draft.model)) {
    errors.model = FIELD_MESSAGES.model;
  }
  if (draft.tonePreset === 'PERSONALIZADO' && draft.tone.trim().length === 0) {
    errors.tone = FIELD_MESSAGES.tone;
  }
  if (draft.guidelines.length > CONSULTANT_FIELD_LIMITS.guidelines) {
    errors.guidelines = FIELD_MESSAGES.guidelines;
  }
  return errors;
}

function formatDateTime(value: string | null): string {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'America/Sao_Paulo',
  });
}

function requestErrorMessage(error: unknown, fallback: string): string {
  return error instanceof ConsultantRequestError ? error.message : fallback;
}

export function PlatformConsultantSettingsPage() {
  const [options, setOptions] = useState<ConsultantOptions | null>(null);
  const [settings, setSettings] = useState<ConsultantGlobalSettings | null>(null);
  const [draft, setDraft] = useState<GlobalDraft | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');

  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  const [versions, setVersions] = useState<readonly ConsultantGlobalSettingsVersion[]>([]);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [pendingRestore, setPendingRestore] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreSuccess, setRestoreSuccess] = useState<string | null>(null);

  const loadVersions = useCallback(async () => {
    try {
      const page = await listConsultantGlobalVersions({ limit: VERSIONS_PAGE_SIZE, offset: 0 });
      setVersions(page.data);
      setVersionsError(null);
    } catch {
      setVersionsError('Não foi possível carregar o histórico de versões.');
    }
  }, []);

  const load = useCallback(async () => {
    setLoadState('loading');
    try {
      const [catalog, current] = await Promise.all([
        getConsultantOptions(),
        getConsultantGlobalSettings(),
      ]);
      setOptions(catalog);
      setSettings(current);
      setDraft(draftFromSettings(current));
      setLoadState('ready');
      await loadVersions();
    } catch {
      setLoadState('error');
    }
  }, [loadVersions]);

  useEffect(() => {
    void load();
  }, [load]);

  function applySaved(saved: ConsultantGlobalSettings) {
    setSettings(saved);
    setDraft(draftFromSettings(saved));
    setFieldErrors({});
  }

  function updateDraft(patch: Partial<GlobalDraft>) {
    if (!draft || !options) {
      return;
    }
    let next: GlobalDraft = { ...draft, ...patch };
    if (patch.provider && patch.provider !== draft.provider) {
      next = {
        ...next,
        model: isValidProviderModel(options, patch.provider, next.model)
          ? next.model
          : defaultModelForProvider(options, patch.provider),
      };
    }
    setDraft(next);
    setFormSuccess(null);
    const touched = Object.keys(patch) as GlobalField[];
    if (touched.some((field) => fieldErrors[field])) {
      setFieldErrors((current) => {
        const copy = { ...current };
        for (const field of touched) {
          delete copy[field];
        }
        return copy;
      });
    }
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !options || saving) {
      return;
    }
    setFormError(null);
    setFormSuccess(null);
    // Mensagem de restauração anterior não deve sobreviver a um novo save.
    setRestoreSuccess(null);
    setRestoreError(null);
    const errors = validateDraft(draft, options);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setFormError('Verifique os campos destacados.');
      return;
    }

    setSaving(true);
    try {
      const saved = await updateConsultantGlobalSettings({
        enabled: draft.enabled,
        provider: draft.provider,
        model: draft.model,
        consultantName: draft.consultantName.trim(),
        tonePreset: draft.tonePreset,
        tone: draft.tonePreset === 'PERSONALIZADO' ? draft.tone.trim() : null,
        emojiPreference: draft.emojiPreference,
        guidelines: emptyToNull(draft.guidelines),
      });
      applySaved(saved);
      setFormSuccess(
        saved.version === null
          ? 'Configuração global salva.'
          : `Configuração global salva (versão ${saved.version}).`,
      );
      await loadVersions();
    } catch (error) {
      if (error instanceof ConsultantRequestError && error.kind === 'validation') {
        setFieldErrors(fieldErrorsFromDetails(error.details, FIELD_MESSAGES) as FieldErrors);
        setFormError('Verifique os campos destacados.');
      } else if (error instanceof ConsultantRequestError && error.kind === 'conflict') {
        setFormError(
          error.message && error.message !== 'Não foi possível concluir a operação. Tente novamente.'
            ? error.message
            : 'A configuração foi alterada por outra pessoa ou o motor de IA não tem credencial. Recarregue e tente novamente.',
        );
      } else {
        setFormError(requestErrorMessage(error, 'Não foi possível salvar a configuração global.'));
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleRestore(version: number) {
    if (restoring) {
      return;
    }
    setRestoring(true);
    setRestoreError(null);
    setRestoreSuccess(null);
    try {
      const restored = await restoreConsultantGlobalVersion(version);
      applySaved(restored);
      setFormSuccess(null);
      setFormError(null);
      setPendingRestore(null);
      setRestoreSuccess(
        restored.version === null
          ? `Versão ${version} restaurada.`
          : `Versão ${version} restaurada como versão ${restored.version}.`,
      );
      await loadVersions();
    } catch (error) {
      setRestoreError(
        error instanceof ConsultantRequestError && error.kind === 'not_found'
          ? 'Esta versão não existe mais.'
          : requestErrorMessage(error, 'Não foi possível restaurar a versão.'),
      );
    } finally {
      setRestoring(false);
    }
  }

  if (loadState !== 'ready' || !options || !settings || !draft) {
    return (
      <StateWrapper
        state={loadState === 'loading' ? 'loading' : 'error'}
        errorMessage="Não foi possível carregar a configuração global do Consultor."
        loadingLabel="Carregando configuração do Consultor"
        onRetry={() => void load()}
        align="start"
      />
    );
  }

  const providerModels = modelsForProvider(options, draft.provider);

  return (
    <div className={consultantStyles.page} data-testid="consultant-global-settings">
      <div className={companyStyles.formIntro}>
        <Typography as="h1" variant="heading">
          Consultor IA
        </Typography>
        <Typography as="p" variant="body" className={companyStyles.formDescription}>
          Configuração única do Consultor Financeiro. Todas as empresas herdam estes valores;
          cada empresa só pode ligar ou desligar o Consultor e adicionar informações próprias.
        </Typography>
        <Typography as="p" variant="caption" className={companyStyles.previewHint}>
          {settings.version === null
            ? 'Versão atual: padrão do sistema (ainda não salva)'
            : `Versão atual: v${settings.version}`}
          {settings.updatedAt ? ` · atualizada em ${formatDateTime(settings.updatedAt)}` : ''}
        </Typography>
      </div>

      <section
        className={companyStyles.formCard}
        aria-labelledby="consultant-global-form-title"
      >
        <Typography as="h2" variant="heading" id="consultant-global-form-title">
          Configuração global
        </Typography>
        <form
          className={consultantStyles.stackForm}
          onSubmit={(event) => void handleSave(event)}
          noValidate
        >
          <SwitchField
            id="consultant-global-enabled"
            label="Consultor habilitado na plataforma"
            checked={draft.enabled}
            hint="Desligado, o Consultor fica indisponível em todas as empresas."
            onChange={(checked) => updateDraft({ enabled: checked })}
          />

          <FormField
            label="Motor de IA"
            htmlFor="consultant-global-provider"
            error={fieldErrors.provider}
          >
            <NativeSelect
              id="consultant-global-provider"
              name="provider"
              value={draft.provider}
              onChange={(event) => {
                const value = event.target.value;
                if (value === 'OPENAI' || value === 'ANTHROPIC') {
                  updateDraft({ provider: value });
                }
              }}
            >
              {options.providers.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label || CONSULTANT_PROVIDER_LABEL[item.id]}
                </option>
              ))}
            </NativeSelect>
          </FormField>

          <FormField label="Modelo" htmlFor="consultant-global-model" error={fieldErrors.model}>
            <NativeSelect
              id="consultant-global-model"
              name="model"
              value={draft.model}
              onChange={(event) => updateDraft({ model: event.target.value })}
            >
              {providerModels.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </NativeSelect>
          </FormField>

          <FormField
            label="Nome do consultor"
            htmlFor="consultant-global-name"
            hint={`Até ${CONSULTANT_FIELD_LIMITS.consultantName} caracteres.`}
            error={fieldErrors.consultantName}
            required
          >
            <Input
              id="consultant-global-name"
              name="consultantName"
              value={draft.consultantName}
              maxLength={CONSULTANT_FIELD_LIMITS.consultantName}
              onChange={(event) => updateDraft({ consultantName: event.target.value })}
            />
          </FormField>

          <FormField label="Tom" htmlFor="consultant-global-tone-preset" error={fieldErrors.tonePreset}>
            <NativeSelect
              id="consultant-global-tone-preset"
              name="tonePreset"
              value={draft.tonePreset}
              onChange={(event) => {
                const value = options.tonePresets.find((item) => item.id === event.target.value);
                if (value) {
                  updateDraft({ tonePreset: value.id });
                }
              }}
            >
              {options.tonePresets.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label || CONSULTANT_TONE_LABEL[item.id]}
                </option>
              ))}
            </NativeSelect>
          </FormField>

          {draft.tonePreset === 'PERSONALIZADO' ? (
            <FormField
              label="Tom personalizado"
              htmlFor="consultant-global-tone"
              hint="Descreva como o Consultor deve se comunicar."
              error={fieldErrors.tone}
              required
            >
              <NativeTextarea
                id="consultant-global-tone"
                name="tone"
                value={draft.tone}
                maxLength={CONSULTANT_FIELD_LIMITS.tone}
                onChange={(event) => updateDraft({ tone: event.target.value })}
              />
            </FormField>
          ) : null}

          <FormField
            label="Emojis"
            htmlFor="consultant-global-emoji"
            error={fieldErrors.emojiPreference}
          >
            <NativeSelect
              id="consultant-global-emoji"
              name="emojiPreference"
              value={draft.emojiPreference}
              onChange={(event) => {
                const value = options.emojiPreferences.find(
                  (item) => item.id === event.target.value,
                );
                if (value) {
                  updateDraft({ emojiPreference: value.id });
                }
              }}
            >
              {options.emojiPreferences.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label || CONSULTANT_EMOJI_LABEL[item.id]}
                </option>
              ))}
            </NativeSelect>
          </FormField>

          <FormField
            label="Diretrizes gerais (opcional)"
            htmlFor="consultant-global-guidelines"
            hint="Complementam o estilo do Consultor e nunca substituem as regras financeiras oficiais. Não inclua dados de uma empresa específica."
            error={fieldErrors.guidelines}
          >
            <NativeTextarea
              id="consultant-global-guidelines"
              name="guidelines"
              value={draft.guidelines}
              maxLength={CONSULTANT_FIELD_LIMITS.guidelines}
              onChange={(event) => updateDraft({ guidelines: event.target.value })}
            />
          </FormField>

          <div className={companyStyles.formActions}>
            <Button type="submit" variant="primary" loading={saving}>
              Salvar configuração global
            </Button>
          </div>
        </form>

        {formError ? (
          <Typography as="p" variant="body" className={companyStyles.formError} role="alert">
            {formError}
          </Typography>
        ) : null}
        {formSuccess ? (
          <Typography as="p" variant="body" className={companyStyles.formSuccess} role="status">
            {formSuccess}
          </Typography>
        ) : null}
      </section>

      <section
        className={companyStyles.formCard}
        aria-labelledby="consultant-global-versions-title"
        data-testid="consultant-global-versions"
      >
        <div className={companyStyles.formIntro}>
          <Typography as="h2" variant="heading" id="consultant-global-versions-title">
            Histórico de versões
          </Typography>
          <Typography as="p" variant="caption" className={companyStyles.formDescription}>
            Restaurar uma versão cria uma nova versão com a mesma configuração. O histórico nunca
            é apagado.
          </Typography>
        </div>

        {versionsError ? (
          <Typography as="p" variant="body" className={companyStyles.formError} role="alert">
            {versionsError}
          </Typography>
        ) : null}

        {versions.length === 0 && !versionsError ? (
          <Typography as="p" variant="body" className={companyStyles.formDescription}>
            Nenhuma versão salva ainda. A plataforma usa a configuração padrão do sistema.
          </Typography>
        ) : null}

        {versions.length > 0 ? (
          <ul className={consultantStyles.versionList}>
            {versions.map((item) => {
              const isCurrent = item.version === settings.version;
              return (
                <li
                  key={item.version}
                  className={consultantStyles.versionItem}
                  data-testid={`consultant-version-${item.version}`}
                >
                  <div className={consultantStyles.versionHeader}>
                    <Typography as="p" variant="label">
                      Versão {item.version}
                    </Typography>
                    {isCurrent ? <Badge variant="success">Atual</Badge> : null}
                  </div>
                  <Typography as="p" variant="caption" className={companyStyles.formDescription}>
                    {formatDateTime(item.createdAt)} · por {item.createdByName ?? '—'}
                    {item.restoredFromVersion !== null
                      ? ` · restaurada da v${item.restoredFromVersion}`
                      : ''}
                  </Typography>
                  <Typography as="p" variant="caption" className={companyStyles.previewHint}>
                    {item.consultantName} · {CONSULTANT_PROVIDER_LABEL[item.provider]} ·{' '}
                    {item.model} · {item.enabled ? 'Habilitado' : 'Desabilitado'}
                  </Typography>

                  {!isCurrent && pendingRestore !== item.version ? (
                    <div className={companyStyles.actions}>
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={restoring}
                        aria-label={`Restaurar versão ${item.version}`}
                        onClick={() => {
                          setPendingRestore(item.version);
                          setRestoreError(null);
                          setRestoreSuccess(null);
                        }}
                      >
                        Restaurar
                      </Button>
                    </div>
                  ) : null}

                  {pendingRestore === item.version ? (
                    <div
                      className={companyStyles.confirmPanel}
                      role="group"
                      aria-label={`Confirmar restauração da versão ${item.version}`}
                    >
                      <Typography as="p" variant="body">
                        Restaurar a versão {item.version}? Uma nova versão será criada com esta
                        configuração e passará a valer para todas as empresas.
                      </Typography>
                      <div className={companyStyles.confirmActions}>
                        <Button
                          type="button"
                          variant="primary"
                          loading={restoring}
                          onClick={() => void handleRestore(item.version)}
                        >
                          Confirmar restauração
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={restoring}
                          onClick={() => setPendingRestore(null)}
                        >
                          Cancelar
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}

        {restoreError ? (
          <Typography as="p" variant="body" className={companyStyles.formError} role="alert">
            {restoreError}
          </Typography>
        ) : null}
        {restoreSuccess ? (
          <Typography as="p" variant="body" className={companyStyles.formSuccess} role="status">
            {restoreSuccess}
          </Typography>
        ) : null}
      </section>
    </div>
  );
}
