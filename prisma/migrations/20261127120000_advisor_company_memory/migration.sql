-- Memória do Consultor por tenant: fatos duradouros contados pelo usuário (setor, regime, objetivos).
-- Não guarda valores financeiros oficiais. Entra no contexto do modo agente como dado não confiável.
--
-- Rollback de emergência:
-- DROP TABLE IF EXISTS "ai_company_memories";
-- DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261127120000_advisor_company_memory';

CREATE TABLE "ai_company_memories" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "content" VARCHAR(280) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_company_memories_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_ai_company_memories_tenant_created" ON "ai_company_memories"("tenant_id", "created_at");

ALTER TABLE "ai_company_memories" ADD CONSTRAINT "ai_company_memories_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
