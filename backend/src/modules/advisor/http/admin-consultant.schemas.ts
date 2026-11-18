import { ValidationError } from '../../../shared/errors/application-error.js';
import {
  AI_CONSULTANT_STATUSES,
  AI_KNOWLEDGE_STATUSES,
  type AiConsultantStatus,
  type AiKnowledgeStatus,
  type AiProviderId,
  type AiEmojiPreference,
  type AiTonePreset,
} from '../domain/types.js';
import { assertAllowedAiModel, isAiProviderId } from '../domain/ai-provider-models.js';
import { assertConsultantName } from '../domain/consultant-name.js';
import { isAiEmojiPreference } from '../domain/emoji-preference.js';
import { isAiTonePreset } from '../domain/tone-presets.js';
import { ADVISOR_ADMIN_FIELD_LIMITS } from './public-dtos.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const PUT_GLOBAL_SETTINGS_BODY_KEYS = new Set([
  'enabled',
  'provider',
  'model',
  'consultantName',
  'tonePreset',
  'tone',
  'emojiPreference',
  'guidelines',
]);
/** Campos que agora só existem na configuração global. */
const GLOBAL_ONLY_TENANT_KEYS = new Set([
  'provider',
  'model',
  'consultantName',
  'tonePreset',
  'tone',
  'emojiPreference',
  'guidelines',
]);
const PUT_TENANT_CONSULTANT_BODY_KEYS = new Set([
  'consultantEnabled',
  'proactiveEnabled',
  'status',
  'businessSegment',
  'businessDescription',
  'adminPrompt',
]);
const PUT_PROVIDER_CREDENTIAL_KEYS = new Set(['credential']);
const CREATE_KNOWLEDGE_BODY_KEYS = new Set(['title', 'content', 'status', 'contentType']);
const UPDATE_KNOWLEDGE_BODY_KEYS = new Set(['title', 'content', 'status']);

function assertObjectBody(body: unknown, label: string): Record<string, unknown> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError(`${label} inválido.`, {
      details: [{ field: 'body', issue: 'must_be_object' }],
      httpStatus: 400,
    });
  }

  return body as Record<string, unknown>;
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32) {
      return true;
    }
  }
  return false;
}

function rejectUnknownKeys(
  record: Record<string, unknown>,
  allowed: Set<string>,
  label: string,
): void {
  const unknown = Object.keys(record).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    throw new ValidationError(`${label} contém campos não permitidos.`, {
      details: unknown.map((field) => ({ field, issue: 'unknown_field' })),
    });
  }
}

export function parseKnowledgeEntryIdParam(params: unknown): string {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    throw new ValidationError('Parâmetro de rota inválido.', {
      details: [{ field: 'entryId', issue: 'required' }],
    });
  }

  const entryId = (params as Record<string, unknown>).entryId;
  if (typeof entryId !== 'string' || !UUID_PATTERN.test(entryId)) {
    throw new ValidationError('Identificador de conhecimento inválido.', {
      details: [{ field: 'entryId', issue: 'invalid_uuid' }],
    });
  }

  return entryId;
}

function parseRequiredBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
  details: Array<{ field: string; issue: string }>,
): void {
  if (typeof value !== 'string') {
    details.push({ field, issue: 'required_string' });
    return;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    details.push({ field, issue: 'required' });
    return;
  }
  if (trimmed.length > maxLength) {
    details.push({ field, issue: 'too_long' });
  }
}

function parseOptionalNullableBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
  details: Array<{ field: string; issue: string }>,
): string | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    details.push({ field, issue: 'invalid_string' });
    return undefined;
  }
  if (value.trim().length > maxLength) {
    details.push({ field, issue: 'too_long' });
  }
  return value;
}

export type PutAdminConsultantGlobalBody = {
  readonly enabled: boolean;
  readonly provider: AiProviderId;
  readonly model: string;
  readonly consultantName: string;
  readonly tonePreset: AiTonePreset;
  readonly tone: string | null;
  readonly emojiPreference: AiEmojiPreference;
  readonly guidelines: string | null;
};

export type PutAdminProviderCredentialBody = {
  readonly credential: string;
};

function trimmedOrNull(value: string | null | undefined): string | null {
  if (value == null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** PUT global: substituição completa (todos os campos obrigatórios exceto tone/guidelines). */
export function parsePutAdminConsultantGlobalBody(body: unknown): PutAdminConsultantGlobalBody {
  const record = assertObjectBody(body, 'Configuração global do Consultor');
  rejectUnknownKeys(record, PUT_GLOBAL_SETTINGS_BODY_KEYS, 'Configuração global do Consultor');

  const details: Array<{ field: string; issue: string }> = [];

  if (typeof record.enabled !== 'boolean') {
    details.push({ field: 'enabled', issue: 'required_boolean' });
  }

  let provider: AiProviderId | undefined;
  if (typeof record.provider !== 'string' || !isAiProviderId(record.provider)) {
    details.push({ field: 'provider', issue: 'invalid_enum' });
  } else {
    provider = record.provider;
  }

  if (typeof record.model !== 'string' || record.model.trim().length === 0) {
    details.push({ field: 'model', issue: 'required_string' });
  } else if (provider !== undefined) {
    try {
      assertAllowedAiModel(provider, record.model);
    } catch {
      details.push({ field: 'model', issue: 'not_allowed' });
    }
  }

  if (typeof record.consultantName !== 'string' || record.consultantName.trim().length === 0) {
    details.push({ field: 'consultantName', issue: 'required_string' });
  } else {
    try {
      assertConsultantName(record.consultantName);
    } catch {
      details.push({ field: 'consultantName', issue: 'invalid_content' });
    }
  }

  let tonePreset: AiTonePreset | undefined;
  if (typeof record.tonePreset !== 'string' || !isAiTonePreset(record.tonePreset)) {
    details.push({ field: 'tonePreset', issue: 'invalid_enum' });
  } else {
    tonePreset = record.tonePreset;
  }

  const tone = parseOptionalNullableBoundedString(
    record.tone,
    'tone',
    ADVISOR_ADMIN_FIELD_LIMITS.tone,
    details,
  );
  if (typeof tone === 'string' && hasControlCharacters(tone.replace(/[\n\r\t]/g, ' '))) {
    details.push({ field: 'tone', issue: 'invalid_content' });
  }
  if (tonePreset === 'PERSONALIZADO' && trimmedOrNull(tone) === null) {
    details.push({ field: 'tone', issue: 'required_for_custom_preset' });
  }

  let emojiPreference: AiEmojiPreference | undefined;
  if (typeof record.emojiPreference !== 'string' || !isAiEmojiPreference(record.emojiPreference)) {
    details.push({ field: 'emojiPreference', issue: 'invalid_enum' });
  } else {
    emojiPreference = record.emojiPreference;
  }

  const guidelines = parseOptionalNullableBoundedString(
    record.guidelines,
    'guidelines',
    ADVISOR_ADMIN_FIELD_LIMITS.globalGuidelines,
    details,
  );

  if (details.length > 0) {
    throw new ValidationError('Configuração global do Consultor inválida.', { details });
  }

  return {
    enabled: record.enabled as boolean,
    provider: provider!,
    model: (record.model as string).trim(),
    consultantName: (record.consultantName as string).trim(),
    tonePreset: tonePreset!,
    tone: tonePreset === 'PERSONALIZADO' ? trimmedOrNull(tone) : null,
    emojiPreference: emojiPreference!,
    guidelines: trimmedOrNull(guidelines),
  };
}

export type PutAdminTenantConsultantBody = {
  readonly consultantEnabled?: boolean;
  readonly proactiveEnabled?: boolean;
  readonly businessSegment?: string | null;
  readonly businessDescription?: string | null;
  readonly adminPrompt?: string | null;
};

/**
 * PUT por empresa: só complementos e interruptores (patch parcial).
 * Campos globais são recusados (managed_globally) para que clientes antigos não
 * sobrescrevam a configuração global em silêncio. status ACTIVE|DISABLED = alias legado de consultantEnabled.
 */
export function parsePutAdminTenantConsultantBody(body: unknown): PutAdminTenantConsultantBody {
  const record = assertObjectBody(body, 'Payload do Consultor');
  const managedGlobally = Object.keys(record).filter((key) => GLOBAL_ONLY_TENANT_KEYS.has(key));
  if (managedGlobally.length > 0) {
    throw new ValidationError(
      'Provedor, modelo, nome, tom, emojis e diretrizes são definidos na configuração global do Consultor.',
      { details: managedGlobally.map((field) => ({ field, issue: 'managed_globally' })) },
    );
  }
  rejectUnknownKeys(record, PUT_TENANT_CONSULTANT_BODY_KEYS, 'Payload do Consultor');

  const details: Array<{ field: string; issue: string }> = [];
  let consultantEnabled: boolean | undefined;
  if (record.consultantEnabled !== undefined) {
    if (typeof record.consultantEnabled !== 'boolean') {
      details.push({ field: 'consultantEnabled', issue: 'invalid_boolean' });
    } else {
      consultantEnabled = record.consultantEnabled;
    }
  }
  if (record.status !== undefined) {
    if (
      typeof record.status !== 'string' ||
      !(AI_CONSULTANT_STATUSES as readonly string[]).includes(record.status)
    ) {
      details.push({ field: 'status', issue: 'invalid_enum' });
    } else {
      const fromStatus = (record.status as AiConsultantStatus) === 'ACTIVE';
      if (consultantEnabled !== undefined && consultantEnabled !== fromStatus) {
        details.push({ field: 'status', issue: 'conflicts_with_consultantEnabled' });
      }
      consultantEnabled = fromStatus;
    }
  }
  let proactiveEnabled: boolean | undefined;
  if (record.proactiveEnabled !== undefined) {
    if (typeof record.proactiveEnabled !== 'boolean') {
      details.push({ field: 'proactiveEnabled', issue: 'invalid_boolean' });
    } else {
      proactiveEnabled = record.proactiveEnabled;
    }
  }

  const businessSegment = parseOptionalNullableBoundedString(
    record.businessSegment,
    'businessSegment',
    ADVISOR_ADMIN_FIELD_LIMITS.businessSegment,
    details,
  );
  const businessDescription = parseOptionalNullableBoundedString(
    record.businessDescription,
    'businessDescription',
    ADVISOR_ADMIN_FIELD_LIMITS.businessDescription,
    details,
  );
  const adminPrompt = parseOptionalNullableBoundedString(
    record.adminPrompt,
    'adminPrompt',
    ADVISOR_ADMIN_FIELD_LIMITS.adminPrompt,
    details,
  );

  if (details.length > 0) {
    throw new ValidationError('Dados do Consultor inválidos.', { details });
  }

  return {
    ...(consultantEnabled !== undefined ? { consultantEnabled } : {}),
    ...(proactiveEnabled !== undefined ? { proactiveEnabled } : {}),
    ...(businessSegment !== undefined ? { businessSegment: trimmedOrNull(businessSegment) } : {}),
    ...(businessDescription !== undefined
      ? { businessDescription: trimmedOrNull(businessDescription) }
      : {}),
    ...(adminPrompt !== undefined ? { adminPrompt: trimmedOrNull(adminPrompt) } : {}),
  };
}

const VERSIONS_DEFAULT_LIMIT = 20;
const VERSIONS_MAX_LIMIT = 100;

export function parseConsultantGlobalVersionsQuery(query: unknown): {
  readonly limit: number;
  readonly offset: number;
} {
  const record =
    query !== null && typeof query === 'object' && !Array.isArray(query)
      ? (query as Record<string, unknown>)
      : {};
  const details: Array<{ field: string; issue: string }> = [];
  const parse = (field: 'limit' | 'offset', fallback: number, min: number, max: number): number => {
    const raw = record[field];
    if (raw === undefined || raw === '') {
      return fallback;
    }
    const value = typeof raw === 'string' && /^[0-9]{1,6}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(value) || value < min || value > max) {
      details.push({ field, issue: 'invalid_integer' });
      return fallback;
    }
    return value;
  };
  const limit = parse('limit', VERSIONS_DEFAULT_LIMIT, 1, VERSIONS_MAX_LIMIT);
  const offset = parse('offset', 0, 0, 100_000);
  if (details.length > 0) {
    throw new ValidationError('Parâmetros de consulta inválidos.', { details });
  }
  return { limit, offset };
}

export function parseConsultantGlobalVersionParam(params: unknown): number {
  const raw =
    params !== null && typeof params === 'object' && !Array.isArray(params)
      ? (params as Record<string, unknown>).version
      : undefined;
  const version = typeof raw === 'string' && /^[1-9][0-9]{0,8}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(version)) {
    throw new ValidationError('Versão inválida.', {
      details: [{ field: 'version', issue: 'invalid_integer' }],
    });
  }
  return version;
}

export function parseProviderParam(params: unknown): AiProviderId {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    throw new ValidationError('Parâmetro de rota inválido.', {
      details: [{ field: 'provider', issue: 'required' }],
    });
  }

  const provider = (params as Record<string, unknown>).provider;
  if (typeof provider !== 'string' || !isAiProviderId(provider)) {
    throw new ValidationError('Provedor de IA inválido.', {
      details: [{ field: 'provider', issue: 'invalid_enum' }],
    });
  }

  return provider;
}

export function parsePutAdminProviderCredentialBody(body: unknown): PutAdminProviderCredentialBody {
  const record = assertObjectBody(body, 'Payload de credencial');
  rejectUnknownKeys(record, PUT_PROVIDER_CREDENTIAL_KEYS, 'Payload de credencial');

  if (typeof record.credential !== 'string') {
    throw new ValidationError('Credencial inválida.', {
      details: [{ field: 'credential', issue: 'required_string' }],
    });
  }

  const credential = record.credential.trim();
  if (credential.length === 0) {
    throw new ValidationError('Credencial inválida.', {
      details: [{ field: 'credential', issue: 'required' }],
    });
  }
  if (credential.length > ADVISOR_ADMIN_FIELD_LIMITS.credential) {
    throw new ValidationError('Credencial inválida.', {
      details: [{ field: 'credential', issue: 'too_long' }],
    });
  }
  if (credential.length < 8 || hasControlCharacters(credential)) {
    throw new ValidationError('Credencial inválida.', {
      details: [{ field: 'credential', issue: 'invalid' }],
    });
  }

  return { credential };
}

export type CreateAdminKnowledgeRequestBody = {
  readonly title: string;
  readonly content: string;
  readonly status: AiKnowledgeStatus;
};

export function parseCreateAdminKnowledgeRequestBody(
  body: unknown,
): CreateAdminKnowledgeRequestBody {
  const record = assertObjectBody(body, 'Payload de conhecimento');
  rejectUnknownKeys(record, CREATE_KNOWLEDGE_BODY_KEYS, 'Payload de conhecimento');

  const details: Array<{ field: string; issue: string }> = [];
  parseRequiredBoundedString(
    record.title,
    'title',
    ADVISOR_ADMIN_FIELD_LIMITS.knowledgeTitle,
    details,
  );
  parseRequiredBoundedString(
    record.content,
    'content',
    ADVISOR_ADMIN_FIELD_LIMITS.knowledgeContent,
    details,
  );

  if (
    record.status !== undefined &&
    (typeof record.status !== 'string' ||
      !(AI_KNOWLEDGE_STATUSES as readonly string[]).includes(record.status))
  ) {
    details.push({ field: 'status', issue: 'invalid_enum' });
  }

  if (record.contentType !== undefined && record.contentType !== 'TEXT') {
    details.push({ field: 'contentType', issue: 'invalid_enum' });
  }

  if (details.length > 0) {
    throw new ValidationError('Dados de conhecimento inválidos.', { details });
  }

  return {
    title: (record.title as string).trim(),
    content: (record.content as string).trim(),
    status:
      record.status === undefined ? 'ACTIVE' : (record.status as AiKnowledgeStatus),
  };
}

export type UpdateAdminKnowledgeRequestBody = {
  readonly title?: string;
  readonly content?: string;
  readonly status?: AiKnowledgeStatus;
};

export function parseUpdateAdminKnowledgeRequestBody(
  body: unknown,
): UpdateAdminKnowledgeRequestBody {
  const record = assertObjectBody(body, 'Payload de atualização de conhecimento');
  rejectUnknownKeys(record, UPDATE_KNOWLEDGE_BODY_KEYS, 'Payload de atualização de conhecimento');

  const details: Array<{ field: string; issue: string }> = [];

  if (record.title !== undefined) {
    parseRequiredBoundedString(
      record.title,
      'title',
      ADVISOR_ADMIN_FIELD_LIMITS.knowledgeTitle,
      details,
    );
  }
  if (record.content !== undefined) {
    parseRequiredBoundedString(
      record.content,
      'content',
      ADVISOR_ADMIN_FIELD_LIMITS.knowledgeContent,
      details,
    );
  }
  if (
    record.status !== undefined &&
    (typeof record.status !== 'string' ||
      !(AI_KNOWLEDGE_STATUSES as readonly string[]).includes(record.status))
  ) {
    details.push({ field: 'status', issue: 'invalid_enum' });
  }

  if (
    record.title === undefined &&
    record.content === undefined &&
    record.status === undefined
  ) {
    details.push({ field: 'body', issue: 'at_least_one_field_required' });
  }

  if (details.length > 0) {
    throw new ValidationError('Dados de atualização de conhecimento inválidos.', { details });
  }

  return {
    ...(record.title !== undefined ? { title: (record.title as string).trim() } : {}),
    ...(record.content !== undefined ? { content: (record.content as string).trim() } : {}),
    ...(record.status !== undefined ? { status: record.status as AiKnowledgeStatus } : {}),
  };
}
