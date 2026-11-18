import {
  ADMIN_API_PREFIX,
  adminConsultantOptionsPath,
  adminConsultantProviderCredentialPath,
  adminConsultantProvidersPath,
  adminTenantConsultantKnowledgeDocumentPath,
  adminTenantConsultantKnowledgeDocumentsPath,
  adminTenantConsultantKnowledgeEntryPath,
  adminTenantConsultantKnowledgePath,
  adminTenantConsultantPath,
} from '../../lib/api-config';
import {
  ConsultantRequestError,
  type ConsultantErrorDetail,
  type ConsultantKnowledgeDocument,
  type ConsultantKnowledgeDocumentProcessingStatus,
  type ConsultantKnowledgeEntry,
  type ConsultantOptions,
  type ConsultantProviderCredentialSource,
  type ConsultantProviderId,
  type ConsultantProviderStatus,
  type ConsultantSettings,
  type ConsultantEmojiPreference,
  type ConsultantGlobalSettings,
  type ConsultantGlobalSettingsVersion,
  type ConsultantGlobalSettingsVersionPage,
  type ConsultantTonePreset,
  type CreateConsultantKnowledgeInput,
  type UpdateConsultantKnowledgeDocumentInput,
  type UpdateConsultantKnowledgeInput,
  type UpdateConsultantGlobalSettingsInput,
  type UpdateTenantConsultantInput,
  type UploadConsultantKnowledgeDocumentInput,
} from './consultant.types';

type ErrorEnvelope = {
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
    readonly details?: ReadonlyArray<ConsultantErrorDetail>;
    readonly requestId?: string;
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isProviderId(value: unknown): value is ConsultantProviderId {
  return value === 'OPENAI' || value === 'ANTHROPIC';
}

function isTonePreset(value: unknown): value is ConsultantTonePreset {
  return (
    value === 'PROFISSIONAL_OBJETIVO' ||
    value === 'CONSULTIVO' ||
    value === 'DIDATICO' ||
    value === 'AMIGAVEL' ||
    value === 'EXECUTIVO' ||
    value === 'PERSONALIZADO'
  );
}

function isEmojiPreference(value: unknown): value is ConsultantEmojiPreference {
  return value === 'NONE' || value === 'MODERATE' || value === 'FREE';
}

async function readJsonBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function isConsultantSettings(value: unknown): value is ConsultantSettings {
  if (!isRecord(value)) {
    return false;
  }
  const status = value.status;
  const disabledReason = value.disabledReason;
  return (
    value.configured === true &&
    (status === 'ACTIVE' || status === 'DISABLED') &&
    (disabledReason === null || disabledReason === 'GLOBAL' || disabledReason === 'TENANT') &&
    isNullableString(value.companyName) &&
    typeof value.consultantEnabled === 'boolean' &&
    typeof value.proactiveEnabled === 'boolean' &&
    typeof value.proactiveEffective === 'boolean' &&
    typeof value.hasTenantComplements === 'boolean' &&
    (value.settingsVersion === null || typeof value.settingsVersion === 'number') &&
    isProviderId(value.provider) &&
    typeof value.model === 'string' &&
    typeof value.consultantName === 'string' &&
    isNullableString(value.businessSegment) &&
    isNullableString(value.businessDescription) &&
    isNullableString(value.adminPrompt) &&
    isTonePreset(value.tonePreset) &&
    isNullableString(value.tone) &&
    isEmojiPreference(value.emojiPreference) &&
    typeof value.globalEnabled === 'boolean' &&
    isNullableString(value.updatedAt)
  );
}

function isGlobalSettingsCore(value: Record<string, unknown>): boolean {
  return (
    typeof value.enabled === 'boolean' &&
    isProviderId(value.provider) &&
    typeof value.model === 'string' &&
    typeof value.consultantName === 'string' &&
    isTonePreset(value.tonePreset) &&
    isNullableString(value.tone) &&
    isEmojiPreference(value.emojiPreference) &&
    isNullableString(value.guidelines)
  );
}

function isConsultantGlobalSettings(value: unknown): value is ConsultantGlobalSettings {
  return (
    isRecord(value) &&
    (value.version === null || typeof value.version === 'number') &&
    isGlobalSettingsCore(value) &&
    isNullableString(value.updatedAt)
  );
}

function isConsultantGlobalSettingsVersion(
  value: unknown,
): value is ConsultantGlobalSettingsVersion {
  return (
    isRecord(value) &&
    typeof value.version === 'number' &&
    isGlobalSettingsCore(value) &&
    (value.restoredFromVersion === null || typeof value.restoredFromVersion === 'number') &&
    typeof value.createdAt === 'string' &&
    isNullableString(value.createdByName)
  );
}

function isConsultantGlobalSettingsVersionPage(
  value: unknown,
): value is ConsultantGlobalSettingsVersionPage {
  if (!isRecord(value) || !Array.isArray(value.data) || !isRecord(value.pagination)) {
    return false;
  }
  const pagination = value.pagination;
  return (
    value.data.every(isConsultantGlobalSettingsVersion) &&
    typeof pagination.limit === 'number' &&
    typeof pagination.offset === 'number' &&
    typeof pagination.total === 'number' &&
    typeof pagination.hasMore === 'boolean'
  );
}

function isModelOption(value: unknown): value is ConsultantOptions['providers'][number]['models'][number] {
  return isRecord(value) && typeof value.id === 'string' && typeof value.label === 'string';
}

function isProviderOption(value: unknown): value is ConsultantOptions['providers'][number] {
  return (
    isRecord(value) &&
    isProviderId(value.id) &&
    typeof value.label === 'string' &&
    Array.isArray(value.models) &&
    value.models.every(isModelOption)
  );
}

function isTonePresetOption(value: unknown): value is ConsultantOptions['tonePresets'][number] {
  return isRecord(value) && isTonePreset(value.id) && typeof value.label === 'string';
}

function isEmojiPreferenceOption(
  value: unknown,
): value is ConsultantOptions['emojiPreferences'][number] {
  return isRecord(value) && isEmojiPreference(value.id) && typeof value.label === 'string';
}

function isConsultantOptions(value: unknown): value is ConsultantOptions {
  return (
    isRecord(value) &&
    Array.isArray(value.providers) &&
    value.providers.every(isProviderOption) &&
    Array.isArray(value.tonePresets) &&
    value.tonePresets.every(isTonePresetOption) &&
    Array.isArray(value.emojiPreferences) &&
    value.emojiPreferences.every(isEmojiPreferenceOption)
  );
}

function isProviderSource(value: unknown): value is ConsultantProviderCredentialSource {
  return value === 'MANAGED' || value === 'ENV' || value === 'NONE';
}

function isProviderStatus(value: unknown): value is ConsultantProviderStatus {
  if (
    !isRecord(value) ||
    !isProviderId(value.provider) ||
    typeof value.configured !== 'boolean' ||
    !isProviderSource(value.source) ||
    !isNullableString(value.displayHint) ||
    !isNullableString(value.configuredAt) ||
    'credential' in value ||
    'apiKey' in value ||
    'value' in value ||
    'encryptedSecret' in value ||
    'prefix' in value
  ) {
    return false;
  }

  if (value.source === 'NONE') {
    return value.configured === false && value.displayHint === null && value.configuredAt === null;
  }

  if (value.source === 'ENV') {
    return value.configured === true && value.displayHint === null && value.configuredAt === null;
  }

  return value.configured === true;
}

function parseProviderStatusList(value: unknown): readonly ConsultantProviderStatus[] | null {
  if (Array.isArray(value) && value.every(isProviderStatus)) {
    return value;
  }
  if (isRecord(value) && Array.isArray(value.data) && value.data.every(isProviderStatus)) {
    return value.data;
  }
  return null;
}

function isKnowledgeEntry(value: unknown): value is ConsultantKnowledgeEntry {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.content === 'string' &&
    value.contentType === 'TEXT' &&
    (value.status === 'ACTIVE' || value.status === 'DISABLED') &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string'
  );
}

function parseKnowledgeList(value: unknown): readonly ConsultantKnowledgeEntry[] | null {
  if (Array.isArray(value) && value.every(isKnowledgeEntry)) {
    return value;
  }
  if (isRecord(value) && Array.isArray(value.data) && value.data.every(isKnowledgeEntry)) {
    return value.data;
  }
  return null;
}

function isProcessingStatus(value: unknown): value is ConsultantKnowledgeDocumentProcessingStatus {
  return (
    value === 'UPLOADED' ||
    value === 'PROCESSING' ||
    value === 'READY' ||
    value === 'FAILED'
  );
}

function isKnowledgeDocument(value: unknown): value is ConsultantKnowledgeDocument {
  if (!isRecord(value)) {
    return false;
  }
  if (
    'storageKey' in value ||
    'checksum' in value ||
    'chunks' in value ||
    'content' in value
  ) {
    return false;
  }
  return (
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.originalFileName === 'string' &&
    typeof value.mimeType === 'string' &&
    typeof value.sizeBytes === 'number' &&
    (value.status === 'ACTIVE' || value.status === 'DISABLED') &&
    isProcessingStatus(value.processingStatus) &&
    typeof value.chunkCount === 'number' &&
    typeof value.extractedCharCount === 'number' &&
    (value.processingErrorCode === null || typeof value.processingErrorCode === 'string') &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string' &&
    isNullableString(value.processedAt)
  );
}

function parseKnowledgeDocumentList(
  value: unknown,
): readonly ConsultantKnowledgeDocument[] | null {
  if (Array.isArray(value) && value.every(isKnowledgeDocument)) {
    return value;
  }
  if (isRecord(value) && Array.isArray(value.data) && value.data.every(isKnowledgeDocument)) {
    return value.data;
  }
  return null;
}

function toConsultantFailure(response: Response, body: unknown): ConsultantRequestError {
  const envelope = isRecord(body) ? (body as ErrorEnvelope) : undefined;
  const code = envelope?.error?.code;
  const requestId = envelope?.error?.requestId;
  const details = envelope?.error?.details;
  const message =
    envelope?.error?.message ?? 'Não foi possível concluir a operação. Tente novamente.';

  if (response.status === 401 || code === 'UNAUTHENTICATED') {
    return new ConsultantRequestError(
      'unauthenticated',
      'Sua sessão expirou. Faça login novamente.',
      { httpStatus: response.status, code, requestId },
    );
  }

  if (response.status === 403 || code === 'FORBIDDEN') {
    return new ConsultantRequestError('forbidden', 'Você não tem permissão para esta operação.', {
      httpStatus: response.status,
      code,
      requestId,
    });
  }

  if (response.status === 404 || code === 'NOT_FOUND') {
    return new ConsultantRequestError('not_found', 'Recurso não encontrado.', {
      httpStatus: response.status,
      code,
      requestId,
    });
  }

  if (response.status === 409 || code === 'CONFLICT') {
    return new ConsultantRequestError('conflict', message, {
      httpStatus: response.status,
      code,
      requestId,
      details,
    });
  }

  if (response.status === 422 || (response.status === 400 && code === 'VALIDATION_ERROR')) {
    const kind = response.status === 400 ? 'bad_request' : 'validation';
    return new ConsultantRequestError(
      kind,
      kind === 'bad_request'
        ? 'Não foi possível processar a solicitação.'
        : 'Verifique os dados informados.',
      { httpStatus: response.status, code, requestId, details },
    );
  }

  if (response.status === 400) {
    return new ConsultantRequestError('bad_request', 'Não foi possível processar a solicitação.', {
      httpStatus: response.status,
      code,
      requestId,
    });
  }

  return new ConsultantRequestError(
    'unavailable',
    'Não foi possível conectar ao serviço. Tente novamente.',
    { httpStatus: response.status, code, requestId },
  );
}

async function consultantFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, {
      ...init,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...init.headers,
      },
    });
  } catch (cause) {
    throw new ConsultantRequestError(
      'unavailable',
      'Não foi possível conectar ao serviço. Tente novamente.',
      { cause },
    );
  }
}

function unavailableBody(httpStatus: number): ConsultantRequestError {
  return new ConsultantRequestError(
    'unavailable',
    'Não foi possível conectar ao serviço. Tente novamente.',
    { httpStatus },
  );
}

export function adminConsultantGlobalSettingsPath(): string {
  return `${ADMIN_API_PREFIX}/consultant/settings`;
}

export function adminConsultantGlobalSettingsVersionsPath(): string {
  return `${adminConsultantGlobalSettingsPath()}/versions`;
}

export function adminConsultantGlobalSettingsRestorePath(version: number): string {
  return `${adminConsultantGlobalSettingsVersionsPath()}/${version}/restore`;
}

export function modelsForProvider(
  options: ConsultantOptions,
  provider: ConsultantProviderId,
): ConsultantOptions['providers'][number]['models'] {
  return options.providers.find((item) => item.id === provider)?.models ?? [];
}

export function defaultModelForProvider(
  options: ConsultantOptions,
  provider: ConsultantProviderId,
): string {
  return modelsForProvider(options, provider)[0]?.id ?? '';
}

export function isValidProviderModel(
  options: ConsultantOptions,
  provider: ConsultantProviderId,
  model: string,
): boolean {
  return modelsForProvider(options, provider).some((item) => item.id === model);
}

export async function listConsultantProviders(): Promise<readonly ConsultantProviderStatus[]> {
  const response = await consultantFetch(adminConsultantProvidersPath(), { method: 'GET' });
  const body = await readJsonBody(response);

  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }

  const list = parseProviderStatusList(body);
  if (list === null) {
    throw unavailableBody(response.status);
  }

  return list;
}

export async function putConsultantProviderCredential(
  provider: ConsultantProviderId,
  credential: string,
): Promise<ConsultantProviderStatus> {
  const response = await consultantFetch(adminConsultantProviderCredentialPath(provider), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential }),
  });
  const body = await readJsonBody(response);

  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }

  if (!isProviderStatus(body)) {
    throw unavailableBody(response.status);
  }

  return body;
}

export async function deleteConsultantProviderCredential(
  provider: ConsultantProviderId,
): Promise<ConsultantProviderStatus | null> {
  const response = await consultantFetch(adminConsultantProviderCredentialPath(provider), {
    method: 'DELETE',
  });

  if (response.status === 204) {
    return null;
  }

  const body = await readJsonBody(response);
  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }

  if (!isProviderStatus(body)) {
    throw unavailableBody(response.status);
  }

  return body;
}

export async function getConsultantOptions(): Promise<ConsultantOptions> {
  const response = await consultantFetch(adminConsultantOptionsPath(), { method: 'GET' });
  const body = await readJsonBody(response);

  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }

  if (!isConsultantOptions(body)) {
    throw unavailableBody(response.status);
  }

  return body;
}

async function readGlobalSettings(response: Response): Promise<ConsultantGlobalSettings> {
  const body = await readJsonBody(response);
  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }
  if (!isConsultantGlobalSettings(body)) {
    throw unavailableBody(response.status);
  }
  return body;
}

export async function getConsultantGlobalSettings(): Promise<ConsultantGlobalSettings> {
  const response = await consultantFetch(adminConsultantGlobalSettingsPath(), { method: 'GET' });
  return readGlobalSettings(response);
}

export async function updateConsultantGlobalSettings(
  input: UpdateConsultantGlobalSettingsInput,
): Promise<ConsultantGlobalSettings> {
  const body: UpdateConsultantGlobalSettingsInput = {
    enabled: input.enabled,
    provider: input.provider,
    model: input.model,
    consultantName: input.consultantName,
    tonePreset: input.tonePreset,
    tone: input.tone,
    emojiPreference: input.emojiPreference,
    guidelines: input.guidelines,
  };
  const response = await consultantFetch(adminConsultantGlobalSettingsPath(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return readGlobalSettings(response);
}

export async function listConsultantGlobalVersions(
  params: { readonly limit?: number; readonly offset?: number } = {},
): Promise<ConsultantGlobalSettingsVersionPage> {
  const query = new URLSearchParams({
    limit: String(params.limit ?? 20),
    offset: String(params.offset ?? 0),
  });
  const response = await consultantFetch(
    `${adminConsultantGlobalSettingsVersionsPath()}?${query.toString()}`,
    { method: 'GET' },
  );
  const body = await readJsonBody(response);
  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }
  if (!isConsultantGlobalSettingsVersionPage(body)) {
    throw unavailableBody(response.status);
  }
  return body;
}

export async function restoreConsultantGlobalVersion(
  version: number,
): Promise<ConsultantGlobalSettings> {
  const response = await consultantFetch(adminConsultantGlobalSettingsRestorePath(version), {
    method: 'POST',
  });
  return readGlobalSettings(response);
}

export async function getTenantConsultant(tenantId: string): Promise<ConsultantSettings> {
  const response = await consultantFetch(adminTenantConsultantPath(tenantId), { method: 'GET' });
  const body = await readJsonBody(response);

  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }

  if (!isConsultantSettings(body)) {
    throw unavailableBody(response.status);
  }

  return body;
}

const TENANT_CONSULTANT_FIELDS = [
  'consultantEnabled',
  'proactiveEnabled',
  'businessSegment',
  'businessDescription',
  'adminPrompt',
] as const satisfies readonly (keyof UpdateTenantConsultantInput)[];

export async function updateTenantConsultant(
  tenantId: string,
  input: UpdateTenantConsultantInput,
): Promise<ConsultantSettings> {
  const allowed: Record<string, unknown> = {};
  for (const key of TENANT_CONSULTANT_FIELDS) {
    if (input[key] !== undefined) {
      allowed[key] = input[key];
    }
  }
  const response = await consultantFetch(adminTenantConsultantPath(tenantId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(allowed),
  });
  const body = await readJsonBody(response);

  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }

  if (!isConsultantSettings(body)) {
    throw unavailableBody(response.status);
  }

  return body;
}

export async function listTenantConsultantKnowledge(
  tenantId: string,
): Promise<readonly ConsultantKnowledgeEntry[]> {
  const response = await consultantFetch(adminTenantConsultantKnowledgePath(tenantId), {
    method: 'GET',
  });
  const body = await readJsonBody(response);

  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }

  const list = parseKnowledgeList(body);
  if (list === null) {
    throw unavailableBody(response.status);
  }

  return list;
}

export function consultantKnowledgeUserMessage(
  error: ConsultantRequestError,
  fallback: string,
): string {
  if (
    error.kind === 'unauthenticated' ||
    error.kind === 'forbidden' ||
    error.kind === 'conflict' ||
    error.kind === 'not_found'
  ) {
    return error.message;
  }

  if (error.kind === 'validation' || error.kind === 'bad_request') {
    const fields = error.details ?? [];
    if (fields.some((item) => item.field === 'title')) {
      return 'Informe um título válido.';
    }
    if (fields.some((item) => item.field === 'content')) {
      return 'Informe o conteúdo do conhecimento.';
    }
    return 'Verifique o título e o conteúdo informados.';
  }

  return fallback;
}

export async function createTenantConsultantKnowledge(
  tenantId: string,
  input: CreateConsultantKnowledgeInput,
): Promise<ConsultantKnowledgeEntry> {
  const response = await consultantFetch(adminTenantConsultantKnowledgePath(tenantId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: input.title,
      content: input.content,
    }),
  });
  const body = await readJsonBody(response);

  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }

  if (!isKnowledgeEntry(body)) {
    throw unavailableBody(response.status);
  }

  return body;
}

export async function updateTenantConsultantKnowledge(
  tenantId: string,
  entryId: string,
  input: UpdateConsultantKnowledgeInput,
): Promise<ConsultantKnowledgeEntry> {
  const response = await consultantFetch(adminTenantConsultantKnowledgeEntryPath(tenantId, entryId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = await readJsonBody(response);

  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }

  if (!isKnowledgeEntry(body)) {
    throw unavailableBody(response.status);
  }

  return body;
}

export async function deleteTenantConsultantKnowledge(
  tenantId: string,
  entryId: string,
): Promise<void> {
  const response = await consultantFetch(adminTenantConsultantKnowledgeEntryPath(tenantId, entryId), {
    method: 'DELETE',
  });

  if (response.status === 204) {
    return;
  }

  const body = await readJsonBody(response);

  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }
}

export function suggestKnowledgeDocumentTitle(fileName: string): string {
  const base = fileName
    .replace(/^.*[/\\]/, '')
    .replace(/\.[^.]+$/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) {
    return 'Documento';
  }
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export function formatKnowledgeDocumentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function knowledgeDocumentKindLabel(mimeType: string, fileName: string): 'Markdown' | 'PDF' {
  const lower = fileName.toLowerCase();
  if (mimeType === 'application/pdf' || lower.endsWith('.pdf')) {
    return 'PDF';
  }
  return 'Markdown';
}

export function knowledgeDocumentProcessingLabel(
  status: ConsultantKnowledgeDocumentProcessingStatus,
): string {
  switch (status) {
    case 'UPLOADED':
      return 'Enviado';
    case 'PROCESSING':
      return 'Processando';
    case 'READY':
      return 'Pronto';
    case 'FAILED':
      return 'Falhou';
  }
}

export function knowledgeDocumentProcessingErrorMessage(code: string | null): string {
  switch (code) {
    case 'KNOWLEDGE_DOCUMENT_PDF_NO_TEXT':
      return 'Não encontramos texto neste PDF. Envie um PDF com texto selecionável.';
    case 'KNOWLEDGE_DOCUMENT_PDF_PARSE_FAILED':
      return 'Não foi possível ler este PDF.';
    case 'KNOWLEDGE_DOCUMENT_EMPTY_TEXT':
      return 'Não encontramos conteúdo textual útil neste arquivo.';
    case 'KNOWLEDGE_DOCUMENT_TEXT_TOO_LARGE':
      return 'O conteúdo extraído é grande demais para este arquivo.';
    case 'KNOWLEDGE_DOCUMENT_CONTENT_INVALID':
      return 'O arquivo enviado não é um Markdown textual válido.';
    case 'KNOWLEDGE_DOCUMENT_TOO_LARGE':
      return 'O arquivo excede o tamanho máximo de 5 MB.';
    default:
      return 'Não foi possível processar este arquivo.';
  }
}

export function consultantKnowledgeDocumentUserMessage(
  error: ConsultantRequestError,
  fallback: string,
): string {
  if (
    error.kind === 'unauthenticated' ||
    error.kind === 'forbidden' ||
    error.kind === 'conflict' ||
    error.kind === 'not_found'
  ) {
    return error.message;
  }

  if (error.code === 'KNOWLEDGE_DOCUMENT_NOT_READY') {
    return 'Somente documentos prontos podem ser ativados.';
  }

  if (error.kind === 'validation' || error.kind === 'bad_request') {
    if (error.message && error.message !== 'Verifique os dados informados.') {
      return error.message;
    }
    return 'Não foi possível enviar este arquivo. Verifique o formato (.md ou .pdf) e o tamanho (até 5 MB).';
  }

  return fallback;
}

export async function listTenantConsultantKnowledgeDocuments(
  tenantId: string,
): Promise<readonly ConsultantKnowledgeDocument[]> {
  const response = await consultantFetch(adminTenantConsultantKnowledgeDocumentsPath(tenantId), {
    method: 'GET',
  });
  const body = await readJsonBody(response);

  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }

  const list = parseKnowledgeDocumentList(body);
  if (list === null) {
    throw unavailableBody(response.status);
  }

  return list;
}

export async function uploadTenantConsultantKnowledgeDocument(
  tenantId: string,
  input: UploadConsultantKnowledgeDocumentInput,
): Promise<ConsultantKnowledgeDocument> {
  const formData = new FormData();
  formData.append('file', input.file, input.file.name);
  if (input.title !== undefined && input.title.trim().length > 0) {
    formData.append('title', input.title.trim());
  }

  const response = await consultantFetch(adminTenantConsultantKnowledgeDocumentsPath(tenantId), {
    method: 'POST',
    body: formData,
  });
  const body = await readJsonBody(response);

  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }

  if (!isKnowledgeDocument(body)) {
    throw unavailableBody(response.status);
  }

  return body;
}

export async function updateTenantConsultantKnowledgeDocument(
  tenantId: string,
  documentId: string,
  input: UpdateConsultantKnowledgeDocumentInput,
): Promise<ConsultantKnowledgeDocument> {
  const response = await consultantFetch(
    adminTenantConsultantKnowledgeDocumentPath(tenantId, documentId),
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  const body = await readJsonBody(response);

  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }

  if (!isKnowledgeDocument(body)) {
    throw unavailableBody(response.status);
  }

  return body;
}

export async function deleteTenantConsultantKnowledgeDocument(
  tenantId: string,
  documentId: string,
): Promise<void> {
  const response = await consultantFetch(
    adminTenantConsultantKnowledgeDocumentPath(tenantId, documentId),
    { method: 'DELETE' },
  );

  if (response.status === 204) {
    return;
  }

  const body = await readJsonBody(response);
  if (!response.ok) {
    throw toConsultantFailure(response, body);
  }
}
