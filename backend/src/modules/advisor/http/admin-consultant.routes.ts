import type { FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';

import { loadEnvironment } from '../../../config/env.js';
import { getPrismaClient } from '../../../infrastructure/database/prisma.js';
import { createFileStorage } from '../../../infrastructure/storage/index.js';
import {
  IntegrationUnavailableError,
  UnauthenticatedError,
  ValidationError,
} from '../../../shared/errors/application-error.js';
import { AUDIT_ACTIONS, createAdminAuditRecorder, fieldNamesMetadata } from '../../audit/index.js';
import { createRequireAuthentication } from '../../auth/http/require-authentication.js';
import { createRequirePlatformRole } from '../../auth/http/require-platform-role.js';
import { createUserRepository } from '../../auth/repositories/user.repository.js';
import { parseTenantIdParam } from '../../tenant/schemas/admin-tenant.schemas.js';
import { createTenantRepository } from '../../tenant/repositories/tenant.repository.js';
import { ADVISOR_KNOWLEDGE_DOCUMENT_MAX_BYTES } from '../domain/advisor-knowledge-document-limits.js';
import { createAdvisorKnowledgeRepository } from '../repositories/advisor-knowledge.repository.js';
import { createAdvisorKnowledgeDocumentRepository } from '../repositories/advisor-knowledge-document.repository.js';
import { createAdvisorPlatformCredentialRepository } from '../repositories/advisor-platform-credential.repository.js';
import { createConsultantConfigRepository } from '../repositories/consultant-config.repository.js';
import { createAdminConsultantProvidersService } from '../services/admin-consultant-providers.service.js';
import { createEffectiveConsultantConfigResolver } from '../services/effective-consultant-config.service.js';
import { createResolveProviderApiKey } from './create-advisor-runtime.js';
import {
  createAdminConsultantService,
  type GlobalSettingsChange,
} from '../services/admin-consultant.service.js';
import { createAdminConsultantKnowledgeDocumentService } from '../services/admin-consultant-knowledge-document.service.js';
import {
  parseCreateAdminKnowledgeRequestBody,
  parseKnowledgeEntryIdParam,
  parseProviderParam,
  parseConsultantGlobalVersionParam,
  parseConsultantGlobalVersionsQuery,
  parsePutAdminConsultantGlobalBody,
  parsePutAdminProviderCredentialBody,
  parsePutAdminTenantConsultantBody,
  parseUpdateAdminKnowledgeRequestBody,
} from './admin-consultant.schemas.js';
import {
  parseKnowledgeDocumentIdParam,
  parseUpdateAdminKnowledgeDocumentRequestBody,
} from './admin-consultant-knowledge-document.schemas.js';

/** Metadados de auditoria: versões e antes/depois só de campos curtos (textos longos ficam no histórico). */
function globalChangeMetadata(change: GlobalSettingsChange): Record<string, unknown> {
  return {
    fromVersion: change.fromVersion,
    toVersion: change.toVersion,
    restoredFromVersion: change.restoredFromVersion,
    fields: [...change.changedFields],
    before: change.before,
    after: change.after,
  };
}

async function readKnowledgeDocumentMultipart(request: {
  parts: () => AsyncIterableIterator<{
    type: 'file' | 'field';
    fieldname: string;
    filename?: string;
    mimetype?: string;
    value?: unknown;
    toBuffer?: () => Promise<Buffer>;
  }>;
}): Promise<{
  body: Buffer;
  originalFileName: string;
  declaredMimeType: string;
  title?: string;
}> {
  let body: Buffer | undefined;
  let originalFileName = 'document';
  let declaredMimeType = '';
  let title: string | undefined;

  for await (const part of request.parts()) {
    if (part.type === 'file') {
      if (part.fieldname !== 'file') {
        throw new ValidationError('Campo de upload inválido.', {
          details: [{ field: part.fieldname, issue: 'unknown_field' }],
        });
      }
      if (!part.toBuffer) {
        throw new ValidationError('Arquivo de conhecimento ausente.', {
          details: [{ field: 'file', issue: 'required' }],
        });
      }
      body = await part.toBuffer();
      originalFileName = part.filename || 'document';
      declaredMimeType = part.mimetype ?? '';
      continue;
    }

    if (part.fieldname === 'title' && typeof part.value === 'string') {
      const trimmed = part.value.trim();
      if (trimmed.length > 0) {
        title = trimmed;
      }
    }
  }

  if (!body) {
    throw new ValidationError('Arquivo de conhecimento ausente.', {
      details: [{ field: 'file', issue: 'required' }],
    });
  }

  return {
    body,
    originalFileName,
    declaredMimeType,
    ...(title !== undefined ? { title } : {}),
  };
}

/**
 * API administrativa do Consultor (F13.4 / F13.8.2A).
 * Configuração, conhecimento textual e documentos — somente ADMIN | SUPER_ADMIN.
 */
export async function registerAdminConsultantRoutes(app: FastifyInstance): Promise<void> {
  await app.register(multipart, {
    limits: {
      fileSize: ADVISOR_KNOWLEDGE_DOCUMENT_MAX_BYTES,
      files: 1,
      fields: 4,
    },
  });

  const prisma = getPrismaClient();
  const tenants = createTenantRepository(prisma);
  const users = createUserRepository(prisma);
  const requireAuthentication = createRequireAuthentication({ users, tenants });
  const requirePlatformRole = createRequirePlatformRole();
  const adminGuard = [requireAuthentication, requirePlatformRole];
  const audit = createAdminAuditRecorder(prisma);
  const environment = loadEnvironment();
  const encryptionKey = environment.integrationEncryptionKey;
  const platformCredentials = createAdvisorPlatformCredentialRepository(prisma);
  const resolveProviderApiKey = createResolveProviderApiKey({
    findEncryptedSecret: async (provider) => {
      const stored = await platformCredentials.findByProvider(provider);
      return stored?.encryptedSecret ?? null;
    },
    encryptionKey,
    envOpenAi: environment.openaiApiKey,
    envAnthropic: environment.anthropicApiKey,
  });
  const consultantConfig = createConsultantConfigRepository(prisma);
  // Ativar o Consultor não cria gatilhos proativos (proatividade é controle separado).
  const adminConsultant = createAdminConsultantService({
    tenants,
    config: consultantConfig,
    resolver: createEffectiveConsultantConfigResolver({ repository: consultantConfig }),
    knowledge: createAdvisorKnowledgeRepository(prisma),
    nodeEnv: environment.nodeEnv,
    resolveProviderApiKey,
  });
  const adminProviders = createAdminConsultantProvidersService({
    credentials: createAdvisorPlatformCredentialRepository(prisma),
    encryptionKey,
    envOpenAi: environment.openaiApiKey,
    envAnthropic: environment.anthropicApiKey,
  });
  const storage = createFileStorage(environment);
  const knowledgeDocuments = createAdminConsultantKnowledgeDocumentService({
    tenants,
    documents: createAdvisorKnowledgeDocumentRepository(prisma),
    storage,
  });

  app.get('/admin/consultant/options', { preHandler: adminGuard }, async (_request, reply) => {
    return reply.status(200).send(adminConsultant.listOptions());
  });

  app.get('/admin/consultant/providers', { preHandler: adminGuard }, async (_request, reply) => {
    return reply.status(200).send({ data: await adminProviders.listProviders() });
  });

  app.put(
    '/admin/consultant/providers/:provider/credential',
    { preHandler: adminGuard },
    async (request, reply) => {
      if (encryptionKey === null) {
        throw new IntegrationUnavailableError(
          'Criptografia de credenciais da plataforma está indisponível.',
        );
      }
      const provider = parseProviderParam(request.params);
      const body = parsePutAdminProviderCredentialBody(request.body);
      const saved = await adminProviders.upsertCredential(provider, body.credential);
      await audit(request, {
        action: AUDIT_ACTIONS.CONSULTANT_PROVIDER_CREDENTIAL_SET,
        tenantId: null,
        targetType: 'ai_provider',
        targetId: null,
        metadata: { provider },
      });
      return reply.status(200).send(saved);
    },
  );

  app.delete(
    '/admin/consultant/providers/:provider/credential',
    { preHandler: adminGuard },
    async (request, reply) => {
      const provider = parseProviderParam(request.params);
      const removed = await adminProviders.deleteCredential(provider);
      await audit(request, {
        action: AUDIT_ACTIONS.CONSULTANT_PROVIDER_CREDENTIAL_REMOVED,
        tenantId: null,
        targetType: 'ai_provider',
        targetId: null,
        metadata: { provider },
      });
      return reply.status(200).send(removed);
    },
  );

  function requireActorUserId(request: { auth?: { userId: string } | null }): string {
    const userId = request.auth?.userId;
    if (!userId) {
      throw new UnauthenticatedError();
    }
    return userId;
  }

  app.get('/admin/consultant/settings', { preHandler: adminGuard }, async (_request, reply) => {
    return reply.status(200).send(await adminConsultant.getGlobalSettings());
  });

  app.put('/admin/consultant/settings', { preHandler: adminGuard }, async (request, reply) => {
    const body = parsePutAdminConsultantGlobalBody(request.body);
    const { settings, change } = await adminConsultant.updateGlobalSettings(
      body,
      requireActorUserId(request),
    );
    await audit(request, {
      action: AUDIT_ACTIONS.CONSULTANT_GLOBAL_SETTINGS_UPDATED,
      tenantId: null,
      targetType: 'consultant_global_settings',
      targetId: null,
      metadata: globalChangeMetadata(change),
    });
    return reply.status(200).send(settings);
  });

  app.get('/admin/consultant/settings/versions', { preHandler: adminGuard }, async (request, reply) => {
    const query = parseConsultantGlobalVersionsQuery(request.query);
    return reply.status(200).send(await adminConsultant.listGlobalVersions(query));
  });

  app.post(
    '/admin/consultant/settings/versions/:version/restore',
    { preHandler: adminGuard },
    async (request, reply) => {
      const version = parseConsultantGlobalVersionParam(request.params);
      const { settings, change } = await adminConsultant.restoreGlobalVersion(
        version,
        requireActorUserId(request),
      );
      await audit(request, {
        action: AUDIT_ACTIONS.CONSULTANT_GLOBAL_SETTINGS_RESTORED,
        tenantId: null,
        targetType: 'consultant_global_settings',
        targetId: null,
        metadata: globalChangeMetadata(change),
      });
      return reply.status(200).send(settings);
    },
  );

  app.get('/admin/tenants/:tenantId/consultant', { preHandler: adminGuard }, async (request, reply) => {
    const tenantId = parseTenantIdParam(request.params);
    return reply.status(200).send(await adminConsultant.getSettings(tenantId));
  });

  app.put('/admin/tenants/:tenantId/consultant', { preHandler: adminGuard }, async (request, reply) => {
    const tenantId = parseTenantIdParam(request.params);
    const body = parsePutAdminTenantConsultantBody(request.body);
    const { settings, change } = await adminConsultant.updateTenantSettings(tenantId, body);
    await audit(request, {
      action: AUDIT_ACTIONS.CONSULTANT_SETTINGS_UPDATED,
      tenantId,
      targetType: 'consultant_settings',
      targetId: tenantId,
      metadata: {
        ...fieldNamesMetadata(body),
        consultantEnabledBefore: change.before.consultantEnabled,
        consultantEnabledAfter: change.after.consultantEnabled,
        proactiveEnabledBefore: change.before.proactiveEnabled,
        proactiveEnabledAfter: change.after.proactiveEnabled,
      },
    });
    return reply.status(200).send(settings);
  });

  app.get(
    '/admin/tenants/:tenantId/consultant/knowledge',
    { preHandler: adminGuard },
    async (request, reply) => {
      const tenantId = parseTenantIdParam(request.params);
      const data = await adminConsultant.listKnowledge(tenantId);
      return reply.status(200).send({ data });
    },
  );

  app.post(
    '/admin/tenants/:tenantId/consultant/knowledge',
    { preHandler: adminGuard },
    async (request, reply) => {
      const tenantId = parseTenantIdParam(request.params);
      const body = parseCreateAdminKnowledgeRequestBody(request.body);
      const auth = request.auth;
      if (!auth) {
        throw new UnauthenticatedError();
      }
      const created = await adminConsultant.createKnowledge(tenantId, body, auth.userId);
      await audit(request, {
        action: AUDIT_ACTIONS.KNOWLEDGE_ENTRY_CREATED,
        tenantId,
        targetType: 'ai_knowledge_entry',
        targetId: created.id,
      });
      return reply.status(201).send(created);
    },
  );

  app.patch(
    '/admin/tenants/:tenantId/consultant/knowledge/:entryId',
    { preHandler: adminGuard },
    async (request, reply) => {
      const tenantId = parseTenantIdParam(request.params);
      const entryId = parseKnowledgeEntryIdParam(request.params);
      const body = parseUpdateAdminKnowledgeRequestBody(request.body);
      const updated = await adminConsultant.updateKnowledge(tenantId, entryId, body);
      await audit(request, {
        action: AUDIT_ACTIONS.KNOWLEDGE_ENTRY_UPDATED,
        tenantId,
        targetType: 'ai_knowledge_entry',
        targetId: updated.id,
      });
      return reply.status(200).send(updated);
    },
  );

  app.delete(
    '/admin/tenants/:tenantId/consultant/knowledge/:entryId',
    { preHandler: adminGuard },
    async (request, reply) => {
      const tenantId = parseTenantIdParam(request.params);
      const entryId = parseKnowledgeEntryIdParam(request.params);
      await adminConsultant.deleteKnowledge(tenantId, entryId);
      await audit(request, {
        action: AUDIT_ACTIONS.KNOWLEDGE_ENTRY_DELETED,
        tenantId,
        targetType: 'ai_knowledge_entry',
        targetId: entryId,
      });
      return reply.status(204).send();
    },
  );

  app.get(
    '/admin/tenants/:tenantId/consultant/knowledge-documents',
    { preHandler: adminGuard },
    async (request, reply) => {
      const tenantId = parseTenantIdParam(request.params);
      const data = await knowledgeDocuments.listDocuments(tenantId);
      return reply.status(200).send({ data });
    },
  );

  app.post(
    '/admin/tenants/:tenantId/consultant/knowledge-documents',
    { preHandler: adminGuard },
    async (request, reply) => {
      const tenantId = parseTenantIdParam(request.params);
      const auth = request.auth;
      if (!auth) {
        throw new UnauthenticatedError();
      }
      const uploaded = await readKnowledgeDocumentMultipart(request);
      const created = await knowledgeDocuments.uploadDocument(tenantId, {
        body: uploaded.body,
        originalFileName: uploaded.originalFileName,
        declaredMimeType: uploaded.declaredMimeType,
        title: uploaded.title,
        createdById: auth.userId,
      });
      await audit(request, {
        action: AUDIT_ACTIONS.KNOWLEDGE_DOCUMENT_CREATED,
        tenantId,
        targetType: 'ai_knowledge_document',
        targetId: created.id,
      });
      return reply.status(201).send(created);
    },
  );

  app.get(
    '/admin/tenants/:tenantId/consultant/knowledge-documents/:documentId',
    { preHandler: adminGuard },
    async (request, reply) => {
      const tenantId = parseTenantIdParam(request.params);
      const documentId = parseKnowledgeDocumentIdParam(request.params);
      return reply.status(200).send(await knowledgeDocuments.getDocument(tenantId, documentId));
    },
  );

  app.patch(
    '/admin/tenants/:tenantId/consultant/knowledge-documents/:documentId',
    { preHandler: adminGuard },
    async (request, reply) => {
      const tenantId = parseTenantIdParam(request.params);
      const documentId = parseKnowledgeDocumentIdParam(request.params);
      const body = parseUpdateAdminKnowledgeDocumentRequestBody(request.body);
      const updated = await knowledgeDocuments.updateDocument(tenantId, documentId, body);
      await audit(request, {
        action: AUDIT_ACTIONS.KNOWLEDGE_DOCUMENT_UPDATED,
        tenantId,
        targetType: 'ai_knowledge_document',
        targetId: updated.id,
        metadata: fieldNamesMetadata(body),
      });
      return reply.status(200).send(updated);
    },
  );

  app.delete(
    '/admin/tenants/:tenantId/consultant/knowledge-documents/:documentId',
    { preHandler: adminGuard },
    async (request, reply) => {
      const tenantId = parseTenantIdParam(request.params);
      const documentId = parseKnowledgeDocumentIdParam(request.params);
      await knowledgeDocuments.deleteDocument(tenantId, documentId);
      await audit(request, {
        action: AUDIT_ACTIONS.KNOWLEDGE_DOCUMENT_DELETED,
        tenantId,
        targetType: 'ai_knowledge_document',
        targetId: documentId,
      });
      return reply.status(204).send();
    },
  );
}
