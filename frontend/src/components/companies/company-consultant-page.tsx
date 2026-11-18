'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';

import { getCompany } from '../../services/admin/companies';
import { CompaniesRequestError } from '../../services/admin/companies.types';
import {
  consultantKnowledgeDocumentUserMessage,
  consultantKnowledgeUserMessage,
  createTenantConsultantKnowledge,
  deleteTenantConsultantKnowledge,
  deleteTenantConsultantKnowledgeDocument,
  getTenantConsultant,
  listTenantConsultantKnowledge,
  listTenantConsultantKnowledgeDocuments,
  suggestKnowledgeDocumentTitle,
  updateTenantConsultant,
  updateTenantConsultantKnowledge,
  updateTenantConsultantKnowledgeDocument,
  uploadTenantConsultantKnowledgeDocument,
  knowledgeDocumentProcessingErrorMessage,
} from '../../services/admin/consultant';
import {
  CONSULTANT_FIELD_LIMITS,
  CONSULTANT_KNOWLEDGE_DOCUMENT_MAX_BYTES,
  ConsultantRequestError,
  type ConsultantKnowledgeDocument,
  type ConsultantKnowledgeEntry,
  type ConsultantSettings,
  type UpdateTenantConsultantInput,
} from '../../services/admin/consultant.types';
import { StateWrapper } from '../financial/state-wrapper';
import { Badge, Button, FormField, Input, Typography } from '../ui';
import { CompanySectionNav } from './company-section-nav';
import {
  CONSULTANT_EMOJI_LABEL,
  CONSULTANT_PROVIDER_LABEL,
  CONSULTANT_TONE_LABEL,
  NativeTextarea,
  SwitchField,
  emptyToNull,
  fieldErrorsFromDetails,
} from './consultant-controls';
import {
  ConsultantKnowledgeDocumentsPanel,
  EMPTY_DOCUMENT_UPLOAD_DRAFT,
  type KnowledgeDocumentUploadDraft,
} from './consultant-knowledge-documents-panel';
import {
  ConsultantKnowledgePanel,
  EMPTY_KNOWLEDGE_DRAFT,
  type KnowledgeDraft,
} from './consultant-knowledge-panel';
import styles from './companies.module.css';
import localStyles from './company-consultant.module.css';

const DOCUMENT_POLL_MS = 2_000;
const DOCUMENT_POLL_MAX = 30;

const GLOBAL_SETTINGS_HREF = '/configuracoes/consultor';

type CompanyConsultantPageProps = {
  readonly companyId: string;
};

type ComplementsDraft = {
  readonly businessSegment: string;
  readonly businessDescription: string;
  readonly adminPrompt: string;
};

type ComplementField = keyof ComplementsDraft;

const COMPLEMENT_FIELD_MESSAGES: Record<ComplementField, string> = {
  businessSegment: `Informe um segmento com até ${CONSULTANT_FIELD_LIMITS.businessSegment} caracteres.`,
  businessDescription: `Informe uma descrição com até ${CONSULTANT_FIELD_LIMITS.businessDescription} caracteres.`,
  adminPrompt: `Informe observações com até ${CONSULTANT_FIELD_LIMITS.adminPrompt} caracteres.`,
};

function complementsFromSettings(settings: ConsultantSettings): ComplementsDraft {
  return {
    businessSegment: settings.businessSegment ?? '',
    businessDescription: settings.businessDescription ?? '',
    adminPrompt: settings.adminPrompt ?? '',
  };
}

function statusPresentation(settings: ConsultantSettings): {
  readonly label: string;
  readonly variant: 'success' | 'neutral' | 'warning';
} {
  if (settings.status === 'ACTIVE') {
    return { label: 'Ativo', variant: 'success' };
  }
  if (settings.disabledReason === 'GLOBAL') {
    return { label: 'Desativado globalmente', variant: 'warning' };
  }
  return { label: 'Desativado nesta empresa', variant: 'neutral' };
}

export function CompanyConsultantPage({ companyId }: CompanyConsultantPageProps) {
  const [companyName, setCompanyName] = useState<string | null>(null);
  const [settings, setSettings] = useState<ConsultantSettings | null>(null);
  const [knowledge, setKnowledge] = useState<readonly ConsultantKnowledgeEntry[]>([]);
  const [documents, setDocuments] = useState<readonly ConsultantKnowledgeDocument[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error' | 'not_found'>('loading');
  const [knowledgeLoadError, setKnowledgeLoadError] = useState<string | null>(null);
  const [documentsLoadError, setDocumentsLoadError] = useState<string | null>(null);

  const [toggleBusy, setToggleBusy] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [toggleSuccess, setToggleSuccess] = useState<string | null>(null);

  const [complements, setComplements] = useState<ComplementsDraft>({
    businessSegment: '',
    businessDescription: '',
    adminPrompt: '',
  });
  const [complementsSaving, setComplementsSaving] = useState(false);
  const [complementsError, setComplementsError] = useState<string | null>(null);
  const [complementsSuccess, setComplementsSuccess] = useState<string | null>(null);
  const [complementsFieldErrors, setComplementsFieldErrors] = useState<
    Partial<Record<ComplementField, string>>
  >({});

  const [knowledgeDraft, setKnowledgeDraft] = useState<KnowledgeDraft>(EMPTY_KNOWLEDGE_DRAFT);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [knowledgeBusy, setKnowledgeBusy] = useState(false);
  const [knowledgeError, setKnowledgeError] = useState<string | null>(null);
  const [knowledgeSuccess, setKnowledgeSuccess] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const [documentUploadDraft, setDocumentUploadDraft] =
    useState<KnowledgeDocumentUploadDraft>(EMPTY_DOCUMENT_UPLOAD_DRAFT);
  const [documentComposerOpen, setDocumentComposerOpen] = useState(false);
  const [documentsBusy, setDocumentsBusy] = useState(false);
  const [documentsUploading, setDocumentsUploading] = useState(false);
  const [documentsError, setDocumentsError] = useState<string | null>(null);
  const [documentsSuccess, setDocumentsSuccess] = useState<string | null>(null);
  const [pendingDocumentDeleteId, setPendingDocumentDeleteId] = useState<string | null>(null);
  const documentPollCountRef = useRef(0);

  const load = useCallback(async () => {
    setLoadState('loading');
    setKnowledgeLoadError(null);
    setDocumentsLoadError(null);
    try {
      const [company, current] = await Promise.all([
        getCompany(companyId),
        getTenantConsultant(companyId),
      ]);
      setCompanyName(company.displayName);
      setSettings(current);
      setComplements(complementsFromSettings(current));

      try {
        const entries = await listTenantConsultantKnowledge(companyId);
        setKnowledge(entries);
      } catch {
        setKnowledge([]);
        setKnowledgeLoadError('Não foi possível carregar o conhecimento desta empresa.');
      }

      try {
        const docs = await listTenantConsultantKnowledgeDocuments(companyId);
        setDocuments(docs);
        documentPollCountRef.current = 0;
      } catch {
        setDocuments([]);
        setDocumentsLoadError('Não foi possível carregar os arquivos desta empresa.');
      }

      setLoadState('ready');
    } catch (error) {
      if (
        (error instanceof CompaniesRequestError || error instanceof ConsultantRequestError) &&
        error.kind === 'not_found'
      ) {
        setLoadState('not_found');
        return;
      }
      setLoadState('error');
    }
  }, [companyId]);

  const refreshDocuments = useCallback(async () => {
    try {
      const docs = await listTenantConsultantKnowledgeDocuments(companyId);
      setDocuments(docs);
      setDocumentsLoadError(null);
    } catch {
      setDocumentsLoadError('Não foi possível atualizar os arquivos desta empresa.');
    }
  }, [companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  const hasPendingDocuments = documents.some(
    (doc) => doc.processingStatus === 'UPLOADED' || doc.processingStatus === 'PROCESSING',
  );

  useEffect(() => {
    if (!hasPendingDocuments) {
      documentPollCountRef.current = 0;
      return;
    }
    if (documentPollCountRef.current >= DOCUMENT_POLL_MAX) {
      return;
    }
    const timer = window.setInterval(() => {
      documentPollCountRef.current += 1;
      void refreshDocuments();
      if (documentPollCountRef.current >= DOCUMENT_POLL_MAX) {
        window.clearInterval(timer);
      }
    }, DOCUMENT_POLL_MS);
    return () => window.clearInterval(timer);
  }, [hasPendingDocuments, refreshDocuments]);

  async function handleToggle(
    field: 'consultantEnabled' | 'proactiveEnabled',
    checked: boolean,
  ) {
    if (toggleBusy) {
      return;
    }
    setToggleBusy(true);
    setToggleError(null);
    setToggleSuccess(null);
    try {
      const input: UpdateTenantConsultantInput =
        field === 'consultantEnabled' ? { consultantEnabled: checked } : { proactiveEnabled: checked };
      const saved = await updateTenantConsultant(companyId, input);
      setSettings(saved);
      if (field === 'consultantEnabled') {
        setToggleSuccess(
          checked ? 'Consultor ativado nesta empresa.' : 'Consultor desativado nesta empresa.',
        );
      } else {
        setToggleSuccess(
          checked ? 'Mensagens proativas ativadas.' : 'Mensagens proativas desativadas.',
        );
      }
    } catch (error) {
      setToggleError(
        error instanceof ConsultantRequestError
          ? error.message
          : 'Não foi possível atualizar o consultor desta empresa.',
      );
    } finally {
      setToggleBusy(false);
    }
  }

  function updateComplement(field: ComplementField, value: string) {
    setComplements((current) => ({ ...current, [field]: value }));
    setComplementsFieldErrors((current) => {
      if (!current[field]) {
        return current;
      }
      const next = { ...current };
      delete next[field];
      return next;
    });
    setComplementsSuccess(null);
  }

  async function handleSaveComplements(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (complementsSaving) {
      return;
    }
    setComplementsSaving(true);
    setComplementsError(null);
    setComplementsSuccess(null);
    setComplementsFieldErrors({});
    try {
      const saved = await updateTenantConsultant(companyId, {
        businessSegment: emptyToNull(complements.businessSegment),
        businessDescription: emptyToNull(complements.businessDescription),
        adminPrompt: emptyToNull(complements.adminPrompt),
      });
      setSettings(saved);
      setComplements(complementsFromSettings(saved));
      setComplementsSuccess('Informações da empresa salvas.');
    } catch (error) {
      if (error instanceof ConsultantRequestError && error.kind === 'validation') {
        setComplementsFieldErrors(fieldErrorsFromDetails(error.details, COMPLEMENT_FIELD_MESSAGES));
        setComplementsError(error.message);
      } else {
        setComplementsError(
          error instanceof ConsultantRequestError
            ? error.message
            : 'Não foi possível salvar as informações da empresa.',
        );
      }
    } finally {
      setComplementsSaving(false);
    }
  }

  function startCreateKnowledge() {
    setEditingEntryId(null);
    setKnowledgeDraft(EMPTY_KNOWLEDGE_DRAFT);
    setPendingDeleteId(null);
    setKnowledgeError(null);
    setKnowledgeSuccess(null);
  }

  function startEditKnowledge(entry: ConsultantKnowledgeEntry) {
    setEditingEntryId(entry.id);
    setKnowledgeDraft({ title: entry.title, content: entry.content });
    setPendingDeleteId(null);
    setKnowledgeError(null);
    setKnowledgeSuccess(null);
  }

  async function handleSaveKnowledge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (knowledgeBusy) {
      return;
    }
    const title = knowledgeDraft.title.trim();
    const content = knowledgeDraft.content.trim();
    if (!title || !content) {
      setKnowledgeError('Informe título e conteúdo do conhecimento.');
      return;
    }

    setKnowledgeBusy(true);
    setKnowledgeError(null);
    setKnowledgeSuccess(null);
    try {
      if (editingEntryId) {
        const updated = await updateTenantConsultantKnowledge(companyId, editingEntryId, {
          title,
          content,
        });
        setKnowledge((current) => current.map((item) => (item.id === updated.id ? updated : item)));
        setKnowledgeSuccess('Conhecimento atualizado.');
      } else {
        const created = await createTenantConsultantKnowledge(companyId, { title, content });
        setKnowledge((current) => [created, ...current]);
        setKnowledgeSuccess('Conhecimento adicionado');
      }
      setEditingEntryId(null);
      setKnowledgeDraft(EMPTY_KNOWLEDGE_DRAFT);
    } catch (error) {
      setKnowledgeError(
        error instanceof ConsultantRequestError
          ? consultantKnowledgeUserMessage(error, 'Não foi possível salvar o conhecimento.')
          : 'Não foi possível salvar o conhecimento.',
      );
    } finally {
      setKnowledgeBusy(false);
    }
  }

  async function handleToggleKnowledge(entry: ConsultantKnowledgeEntry) {
    if (knowledgeBusy) {
      return;
    }
    setKnowledgeBusy(true);
    setKnowledgeError(null);
    setKnowledgeSuccess(null);
    setPendingDeleteId(null);
    try {
      const updated = await updateTenantConsultantKnowledge(companyId, entry.id, {
        status: entry.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE',
      });
      setKnowledge((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setKnowledgeSuccess(
        updated.status === 'ACTIVE' ? 'Conhecimento ativado.' : 'Conhecimento desativado.',
      );
    } catch (error) {
      setKnowledgeError(
        error instanceof ConsultantRequestError
          ? consultantKnowledgeUserMessage(error, 'Não foi possível atualizar o conhecimento.')
          : 'Não foi possível atualizar o conhecimento.',
      );
    } finally {
      setKnowledgeBusy(false);
    }
  }

  async function handleDeleteKnowledge(entryId: string) {
    if (knowledgeBusy) {
      return;
    }
    setKnowledgeBusy(true);
    setKnowledgeError(null);
    setKnowledgeSuccess(null);
    try {
      await deleteTenantConsultantKnowledge(companyId, entryId);
      setKnowledge((current) => current.filter((item) => item.id !== entryId));
      if (editingEntryId === entryId) {
        setEditingEntryId(null);
        setKnowledgeDraft(EMPTY_KNOWLEDGE_DRAFT);
      }
      setPendingDeleteId(null);
      setKnowledgeSuccess('Conhecimento excluído.');
    } catch (error) {
      setKnowledgeError(
        error instanceof ConsultantRequestError
          ? consultantKnowledgeUserMessage(error, 'Não foi possível excluir o conhecimento.')
          : 'Não foi possível excluir o conhecimento.',
      );
    } finally {
      setKnowledgeBusy(false);
    }
  }

  async function handleUploadDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (documentsUploading || documentsBusy) {
      return;
    }
    const file = documentUploadDraft.file;
    if (!file) {
      setDocumentsError('Selecione um arquivo .md ou .pdf.');
      return;
    }
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.md') && !lower.endsWith('.pdf')) {
      setDocumentsError('Formato não suportado. Envie um arquivo .md ou .pdf.');
      return;
    }
    if (file.size > CONSULTANT_KNOWLEDGE_DOCUMENT_MAX_BYTES) {
      setDocumentsError('O arquivo excede o tamanho máximo de 5 MB.');
      return;
    }

    setDocumentsUploading(true);
    setDocumentsError(null);
    setDocumentsSuccess(null);
    try {
      const title =
        documentUploadDraft.title.trim() || suggestKnowledgeDocumentTitle(file.name);
      const created = await uploadTenantConsultantKnowledgeDocument(companyId, {
        file,
        title,
      });
      setDocuments((current) => [created, ...current.filter((item) => item.id !== created.id)]);
      setDocumentUploadDraft(EMPTY_DOCUMENT_UPLOAD_DRAFT);
      setDocumentComposerOpen(false);
      documentPollCountRef.current = 0;
      if (created.processingStatus === 'READY') {
        setDocumentsSuccess('Arquivo enviado e pronto.');
      } else if (created.processingStatus === 'FAILED') {
        setDocumentsError(knowledgeDocumentProcessingErrorMessage(created.processingErrorCode));
      } else {
        setDocumentsSuccess('Arquivo enviado. Processando…');
      }
    } catch (error) {
      setDocumentsError(
        error instanceof ConsultantRequestError
          ? consultantKnowledgeDocumentUserMessage(error, 'Não foi possível enviar o arquivo.')
          : 'Não foi possível enviar o arquivo.',
      );
    } finally {
      setDocumentsUploading(false);
    }
  }

  async function handleToggleDocument(document: ConsultantKnowledgeDocument) {
    if (documentsBusy || documentsUploading) {
      return;
    }
    if (document.status === 'DISABLED' && document.processingStatus !== 'READY') {
      setDocumentsError('Somente documentos prontos podem ser ativados.');
      return;
    }
    setDocumentsBusy(true);
    setDocumentsError(null);
    setDocumentsSuccess(null);
    try {
      const updated = await updateTenantConsultantKnowledgeDocument(companyId, document.id, {
        status: document.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE',
      });
      setDocuments((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setDocumentsSuccess(updated.status === 'ACTIVE' ? 'Arquivo ativado.' : 'Arquivo desativado.');
    } catch (error) {
      setDocumentsError(
        error instanceof ConsultantRequestError
          ? consultantKnowledgeDocumentUserMessage(error, 'Não foi possível atualizar o arquivo.')
          : 'Não foi possível atualizar o arquivo.',
      );
    } finally {
      setDocumentsBusy(false);
    }
  }

  async function handleDeleteDocument(documentId: string) {
    if (documentsBusy || documentsUploading) {
      return;
    }
    setDocumentsBusy(true);
    setDocumentsError(null);
    setDocumentsSuccess(null);
    try {
      await deleteTenantConsultantKnowledgeDocument(companyId, documentId);
      setDocuments((current) => current.filter((item) => item.id !== documentId));
      setPendingDocumentDeleteId(null);
      setDocumentsSuccess('Arquivo excluído.');
    } catch (error) {
      setDocumentsError(
        error instanceof ConsultantRequestError
          ? consultantKnowledgeDocumentUserMessage(error, 'Não foi possível excluir o arquivo.')
          : 'Não foi possível excluir o arquivo.',
      );
    } finally {
      setDocumentsBusy(false);
    }
  }

  const documentsSlot = (
    <ConsultantKnowledgeDocumentsPanel
      documents={documents}
      uploadDraft={documentUploadDraft}
      uploading={documentsUploading}
      busy={documentsBusy}
      error={documentsError}
      success={documentsSuccess}
      loadError={documentsLoadError}
      pendingDeleteId={pendingDocumentDeleteId}
      composerOpen={documentComposerOpen}
      onComposerOpenChange={setDocumentComposerOpen}
      onUploadDraftChange={setDocumentUploadDraft}
      onUpload={(event) => void handleUploadDocument(event)}
      onToggle={(document) => void handleToggleDocument(document)}
      onAskDelete={setPendingDocumentDeleteId}
      onConfirmDelete={(documentId) => void handleDeleteDocument(documentId)}
      onRefresh={() => void refreshDocuments()}
      onDismissSuccess={() => setDocumentsSuccess(null)}
    />
  );

  const wrapperState =
    loadState === 'ready' ? 'ready' : loadState === 'loading' ? 'loading' : 'error';
  const errorMessage =
    loadState === 'not_found'
      ? 'Empresa não encontrada.'
      : 'Não foi possível carregar o consultor.';
  const displayCompanyName = settings?.companyName ?? companyName ?? 'esta empresa';
  const status = settings ? statusPresentation(settings) : null;

  return (
    <CompanySectionNav companyId={companyId} companyName={companyName}>
      {loadState !== 'ready' || !settings || !status ? (
        <StateWrapper
          state={wrapperState === 'ready' ? 'error' : wrapperState}
          errorMessage={errorMessage}
          loadingLabel="Carregando consultor"
          onRetry={loadState === 'not_found' ? undefined : () => void load()}
          align="start"
        />
      ) : (
        <div className={localStyles.page}>
          <div className={styles.formIntro}>
            <Typography as="h2" variant="heading">
              Consultor Financeiro
            </Typography>
            <Typography as="p" variant="body" className={styles.formDescription}>
              O Consultor é configurado uma vez para toda a plataforma. Aqui você liga ou
              desliga o Consultor nesta empresa e adiciona informações próprias dela.
            </Typography>
          </div>

          <section
            className={styles.appearanceSection}
            data-testid="consultant-global-summary"
            aria-labelledby="consultant-global-summary-title"
          >
            <div className={styles.appearanceSectionHeader}>
              <Typography as="h3" variant="label" id="consultant-global-summary-title">
                Configuração global herdada
              </Typography>
              <Typography as="p" variant="caption" className={styles.appearanceHelp}>
                Nome, motor de IA, tom e emojis valem para todas as empresas e não podem ser
                alterados aqui.
              </Typography>
            </div>
            <dl className={localStyles.summaryList}>
              <div>
                <dt>Nome</dt>
                <dd>{settings.consultantName}</dd>
              </div>
              <div>
                <dt>Motor de IA</dt>
                <dd>
                  {CONSULTANT_PROVIDER_LABEL[settings.provider]} · {settings.model}
                </dd>
              </div>
              <div>
                <dt>Tom</dt>
                <dd>{CONSULTANT_TONE_LABEL[settings.tonePreset]}</dd>
              </div>
              <div>
                <dt>Emojis</dt>
                <dd>{CONSULTANT_EMOJI_LABEL[settings.emojiPreference]}</dd>
              </div>
              <div>
                <dt>Versão</dt>
                <dd>
                  {settings.settingsVersion === null
                    ? 'Padrão do sistema'
                    : `v${settings.settingsVersion}`}
                </dd>
              </div>
            </dl>
            <div>
              <Link href={GLOBAL_SETTINGS_HREF} className={localStyles.globalSettingsLink}>
                Editar configuração global
              </Link>
            </div>
          </section>

          <section
            className={styles.appearanceSection}
            data-testid="consultant-company-status"
            aria-labelledby="consultant-company-status-title"
          >
            <div className={styles.appearanceSectionHeader}>
              <Typography as="h3" variant="label" id="consultant-company-status-title">
                Status em {displayCompanyName}
              </Typography>
            </div>
            <div className={localStyles.statusLine} data-testid="consultant-status-line">
              <Badge variant={status.variant}>{status.label}</Badge>
              {settings.disabledReason === 'GLOBAL' ? (
                <Typography as="span" variant="caption" className={styles.appearanceHelp}>
                  O Consultor está desligado na configuração global da plataforma.
                </Typography>
              ) : null}
            </div>

            <SwitchField
              id="consultant-enabled"
              label="Consultor ativo nesta empresa"
              checked={settings.consultantEnabled}
              disabled={toggleBusy}
              onChange={(checked) => void handleToggle('consultantEnabled', checked)}
            />
            <SwitchField
              id="consultant-proactive-enabled"
              label="Mensagens proativas"
              checked={settings.proactiveEnabled}
              disabled={toggleBusy}
              hint={
                settings.proactiveEnabled && !settings.proactiveEffective
                  ? 'Ligadas nesta empresa, mas sem efeito enquanto o Consultor estiver desativado. Ligar esta opção não cria gatilhos automaticamente.'
                  : 'Ligar esta opção não cria gatilhos automaticamente. Configure os gatilhos na aba de gatilhos desta empresa.'
              }
              onChange={(checked) => void handleToggle('proactiveEnabled', checked)}
            />

            {toggleError ? (
              <Typography as="p" variant="body" className={styles.formError} role="alert">
                {toggleError}
              </Typography>
            ) : null}
            {toggleSuccess ? (
              <Typography as="p" variant="body" className={styles.formSuccess} role="status">
                {toggleSuccess}
              </Typography>
            ) : null}
          </section>

          <section
            className={styles.appearanceSection}
            data-testid="consultant-complements"
            aria-labelledby="consultant-complements-title"
          >
            <div className={styles.appearanceSectionHeader}>
              <Typography as="h3" variant="label" id="consultant-complements-title">
                Informações da empresa (opcional)
              </Typography>
              <Typography as="p" variant="caption" className={styles.appearanceHelp}>
                Complementos usados apenas nesta empresa. A empresa funciona normalmente sem eles.
              </Typography>
            </div>
            <form
              className={localStyles.stackForm}
              onSubmit={(event) => void handleSaveComplements(event)}
              noValidate
            >
              <FormField
                label="Segmento"
                htmlFor="consultant-business-segment"
                error={complementsFieldErrors.businessSegment}
              >
                <Input
                  id="consultant-business-segment"
                  name="businessSegment"
                  value={complements.businessSegment}
                  maxLength={CONSULTANT_FIELD_LIMITS.businessSegment}
                  placeholder="Ex.: Clínica, varejo, serviços"
                  onChange={(event) => updateComplement('businessSegment', event.target.value)}
                />
              </FormField>
              <FormField
                label="Descrição da empresa"
                htmlFor="consultant-business-description"
                error={complementsFieldErrors.businessDescription}
              >
                <NativeTextarea
                  id="consultant-business-description"
                  name="businessDescription"
                  value={complements.businessDescription}
                  maxLength={CONSULTANT_FIELD_LIMITS.businessDescription}
                  onChange={(event) =>
                    updateComplement('businessDescription', event.target.value)
                  }
                />
              </FormField>
              <FormField
                label="Observações da empresa"
                htmlFor="consultant-admin-prompt"
                hint="Tratadas como informação sobre a empresa. Não alteram as regras financeiras oficiais."
                error={complementsFieldErrors.adminPrompt}
              >
                <NativeTextarea
                  id="consultant-admin-prompt"
                  name="adminPrompt"
                  value={complements.adminPrompt}
                  maxLength={CONSULTANT_FIELD_LIMITS.adminPrompt}
                  onChange={(event) => updateComplement('adminPrompt', event.target.value)}
                />
              </FormField>
              <div className={styles.formActions}>
                <Button type="submit" variant="primary" loading={complementsSaving}>
                  Salvar informações
                </Button>
              </div>
            </form>
            {complementsError ? (
              <Typography as="p" variant="body" className={styles.formError} role="alert">
                {complementsError}
              </Typography>
            ) : null}
            {complementsSuccess ? (
              <Typography as="p" variant="body" className={styles.formSuccess} role="status">
                {complementsSuccess}
              </Typography>
            ) : null}
          </section>

          <ConsultantKnowledgePanel
            draft={knowledgeDraft}
            editingEntryId={editingEntryId}
            entries={knowledge}
            busy={knowledgeBusy}
            error={knowledgeError}
            success={knowledgeSuccess}
            loadError={knowledgeLoadError}
            pendingDeleteId={pendingDeleteId}
            onDraftChange={setKnowledgeDraft}
            onSubmit={(event) => void handleSaveKnowledge(event)}
            onStartCreate={startCreateKnowledge}
            onStartEdit={startEditKnowledge}
            onToggle={(entry) => void handleToggleKnowledge(entry)}
            onAskDelete={setPendingDeleteId}
            onConfirmDelete={(entryId) => void handleDeleteKnowledge(entryId)}
            onDismissSuccess={() => setKnowledgeSuccess(null)}
            documentsSlot={documentsSlot}
          />
        </div>
      )}
    </CompanySectionNav>
  );
}
