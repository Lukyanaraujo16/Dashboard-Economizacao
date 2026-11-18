-- Consultor IA: configuração global única + histórico de versões (expand).
-- Colunas legadas de ai_tenant_settings permanecem intactas para rollback.

-- CreateTable
CREATE TABLE "ai_platform_consultant_settings" (
    "id" UUID NOT NULL,
    "singleton_key" TEXT NOT NULL DEFAULT 'default',
    "version" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "provider" "ai_provider" NOT NULL,
    "model" TEXT NOT NULL,
    "consultant_name" TEXT NOT NULL,
    "tone_preset" "ai_tone_preset" NOT NULL,
    "tone" TEXT,
    "emoji_preference" "ai_emoji_preference" NOT NULL,
    "guidelines" TEXT,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_platform_consultant_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_platform_consultant_settings_versions" (
    "id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "provider" "ai_provider" NOT NULL,
    "model" TEXT NOT NULL,
    "consultant_name" TEXT NOT NULL,
    "tone_preset" "ai_tone_preset" NOT NULL,
    "tone" TEXT,
    "emoji_preference" "ai_emoji_preference" NOT NULL,
    "guidelines" TEXT,
    "restored_from_version" INTEGER,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_platform_consultant_settings_versions_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "ai_tenant_settings"
    ADD COLUMN "consultant_enabled" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN "proactive_enabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "ai_runs" ADD COLUMN "settings_version" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "uq_ai_platform_consultant_settings_singleton" ON "ai_platform_consultant_settings"("singleton_key");

-- CreateIndex
CREATE UNIQUE INDEX "uq_ai_platform_consultant_settings_versions_version" ON "ai_platform_consultant_settings_versions"("version");

-- AddForeignKey
ALTER TABLE "ai_platform_consultant_settings" ADD CONSTRAINT "ai_platform_consultant_settings_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_platform_consultant_settings_versions" ADD CONSTRAINT "ai_platform_consultant_settings_versions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Data: configuração global aprovada (versão 1). Idêntica aos defaults do código.
INSERT INTO "ai_platform_consultant_settings"
    ("id", "singleton_key", "version", "enabled", "provider", "model", "consultant_name",
     "tone_preset", "tone", "emoji_preference", "guidelines", "updated_at")
VALUES
    (gen_random_uuid(), 'default', 1, true, 'OPENAI', 'gpt-5.4-mini', 'Alfred',
     'CONSULTIVO', NULL, 'MODERATE', NULL, CURRENT_TIMESTAMP);

INSERT INTO "ai_platform_consultant_settings_versions"
    ("id", "version", "enabled", "provider", "model", "consultant_name",
     "tone_preset", "tone", "emoji_preference", "guidelines")
VALUES
    (gen_random_uuid(), 1, true, 'OPENAI', 'gpt-5.4-mini', 'Alfred',
     'CONSULTIVO', NULL, 'MODERATE', NULL);

-- Data: preserva a proatividade de quem já tinha o Consultor ativo.
-- consultant_enabled fica true para todos (decisão aprovada: todas as empresas ativas).
-- Nenhum gatilho é criado; nenhuma linha nova de tenant é criada.
UPDATE "ai_tenant_settings" SET "proactive_enabled" = true WHERE "status" = 'ACTIVE';
