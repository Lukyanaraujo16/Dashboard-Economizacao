# ADR-052 — Configuração global do Consultor

**Status:** aceito para homologação local (2026-11-17). Produção: não aplicado.
**Substitui parcialmente:** a regra de `docs/09.24-convencoes-ia.md` §"provider e model efetivos vêm de
`ai_tenant_settings` por tenant" e "Sem settings = `NOT_CONFIGURED`".

## Contexto

Cada empresa precisava de uma linha em `ai_tenant_settings` com `status = ACTIVE` e com provider, model,
nome, tom e emoji repetidos para o Consultor funcionar. Empresa nova ficava `NOT_CONFIGURED`.
Inventário de produção (leitura autorizada, 2026-11-17): Clinica Life e Marielle Brito tinham a mesma
identidade (OPENAI · gpt-5.4-mini · Alfred · CONSULTIVO · MODERATE); Agência Blooty não tinha linha
(0 gatilhos, 0 marcador de bootstrap, 0 insights, 0 eventos, 0 mensagens SYSTEM).

## Decisão

- **Global única** (`ai_platform_consultant_settings`, singleton `default`): enabled, provider, model,
  consultantName, tonePreset, tone, emojiPreference, guidelines. Cada gravação gera versão imutável em
  `ai_platform_consultant_settings_versions` (autor, data). Restaurar cria nova versão (`restored_from_version`).
- **Defaults do código** = versão 1 aprovada (OPENAI · gpt-5.4-mini · Alfred · CONSULTIVO · sem tom
  personalizado · MODERATE · sem diretrizes · habilitado). Sem linha global, valem os defaults.
- **Por empresa** (`ai_tenant_settings`, opcional): `consultant_enabled` (default true), `proactive_enabled`
  (default false), segmento, descrição, `admin_prompt` ("Observações da empresa", continua `UNTRUSTED`).
  Sem personalização de provider/model/nome/tom/emoji nesta versão.
- **Resolução única** `resolveEffectiveConsultantConfig` (`domain/effective-consultant-config.ts`), exposta por
  `createEffectiveConsultantConfigResolver`. Consumidores: chat (agente e legado), status, contexto,
  narração proativa, avaliação proativa e admin.
  - Status: global desligado → `DISABLED`/`GLOBAL`; empresa desligada → `DISABLED`/`TENANT`; senão `ACTIVE`.
  - Proatividade efetiva = chat ativo **e** `proactive_enabled` explícito. Ausência de linha nunca liga
    proatividade. Avaliação e narração proativas respeitam isso.
  - Ativar Consultor ou proatividade **não** cria gatilhos (o bootstrap automático na ativação foi removido).
- **Contexto automático**: `TENANT_PROFILE` começa com `companyName` (de `tenants.display_name`, sanitizado
  em uma linha, até 120 caracteres; dado, não instrução). Diretrizes globais entram como `platformGuidelines`
  no perfil, com ressalva de que não alteram regras oficiais.
- **Identidade**: instruções do agente usam o nome global ("Você é Alfred…"), com apresentação só quando
  natural. Sem nome, mantém a frase original.
- **Orçamento de contexto (modo agente)**: o builder recebe as instruções efetivamente enviadas
  (`platformInstructions`); antes, o orçamento de 24k era calculado com o texto legado (~22k) e esvaziava
  `TENANT_PROFILE`, `ADMIN_CONTEXT`, `TENANT_KNOWLEDGE` e histórico. O modo legado não mudou.
- **Rastreabilidade**: `ai_runs.settings_version`. Auditoria `consultant.global_settings_updated|restored`
  com versões e antes/depois de campos curtos; textos longos ficam no histórico de versões.
- **Precedência**: instruções oficiais do código > configuração global > contexto automático da empresa >
  observações/conhecimento/documentos (`UNTRUSTED`) > mensagem do usuário.

## API

- `GET|PUT /admin/consultant/settings`, `GET /admin/consultant/settings/versions`,
  `POST /admin/consultant/settings/versions/:version/restore` (ADMIN | SUPER_ADMIN; bloqueado em modo suporte).
- `GET /admin/tenants/:tenantId/consultant`: valores efetivos herdados + complementos.
- `PUT /admin/tenants/:tenantId/consultant`: só `consultantEnabled`, `proactiveEnabled`, `businessSegment`,
  `businessDescription`, `adminPrompt` (`status` ACTIVE|DISABLED aceito como alias legado). Campos globais
  → 422 `managed_globally` (cliente antigo não sobrescreve o global em silêncio).

## Migração (expand-and-contract)

Migration `20261117120000_advisor_global_consultant_settings` (aditiva): cria as duas tabelas, insere a
versão 1 aprovada, adiciona `consultant_enabled`/`proactive_enabled` e `ai_runs.settings_version`, e marca
`proactive_enabled = true` onde `status = 'ACTIVE'` (preserva Clinica Life e Marielle Brito).
Colunas legadas (provider, model, consultant_name, tone_preset, tone, emoji_preference, status) ficam
intactas e recebem sombra do global em gravações novas, para rollback de código. Remoção = ciclo futuro.

## Rollback (simulado localmente em 2026-11-17, banco descartável)

Simulação: código anterior (HEAD) + schema antigo → migration nova + escritas do código novo →
código anterior sobre o banco migrado (leitura e escrita) → código novo de volta. Nenhuma perda de dados
(versões globais, complementos, observações e gatilhos preservados).

**Durante o rollback (código anterior rodando no banco migrado):**
- Funciona sem erro: as colunas e tabelas novas são ignoradas.
- Lê só as colunas legadas. Empresas sem linha voltam a `NOT_CONFIGURED`; empresas com linha legada
  `DISABLED` voltam a ficar desativadas (a ativação aprovada não é visível ao código anterior).
- Linhas criadas pelo código novo têm sombra (provider/model/nome/tom/emoji do global no momento e
  `status` acompanhando `consultant_enabled`), então funcionam no código anterior.
- Alterações globais feitas após a migração não são vistas (o código anterior usa a sombra por empresa).

**Ao voltar para o código novo (roll-forward) — procedimento obrigatório:**
Linhas gravadas pelo código anterior durante a janela mudam só `status` (e o bootstrap cria gatilhos).
Sem reconciliação, uma empresa desligada no código anterior volta ativa e a proatividade fica divergente.
Rodar, com o instante de início do rollback:

```sql
UPDATE ai_tenant_settings
SET consultant_enabled = (status = 'ACTIVE'),
    proactive_enabled  = (status = 'ACTIVE')
WHERE updated_at >= :rollback_started_at;
```

(mesma semântica da migration: no modelo anterior, `ACTIVE` = chat e narração proativa ligados).
Empresas criadas sem linha durante a janela continuam herdando o global com proatividade desligada.

**Rollback de dados (só se o código novo for abandonado):** a migration só cria e adiciona; desfazer =
remover `ai_platform_consultant_settings`, `ai_platform_consultant_settings_versions`,
`ai_tenant_settings.consultant_enabled|proactive_enabled` e `ai_runs.settings_version`.

**Configuração:** restaurar versão anterior pelo painel (gera nova versão).
