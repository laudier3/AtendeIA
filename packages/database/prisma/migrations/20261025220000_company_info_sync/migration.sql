-- Sincronização dos dados da empresa (out/2026): o CompanyConfig vira a
-- fonte canônica de 'Sobre a empresa' (description) e 'Endereço' (address)
-- — os MESMOS campos do modal de configuração. O conteúdo legado dos itens
-- INFO ativos é migrado (CompanyConfig sempre vence — COALESCE) e os itens
-- legados são desligados: a tool get_business_info os exclui e entrega
-- esses dados via `empresa` (descricao/endereco).

-- Backfill 1: tenants JÁ com CompanyConfig — preenche description/address
-- vazios a partir do item INFO legado ATIVO (só conteúdo não-vazio).
UPDATE "CompanyConfig" AS c
SET "description" = COALESCE(c."description", src."description"),
    "address"     = COALESCE(c."address", src."address"),
    "updatedAt"   = now()
FROM (
  SELECT k."tenantId",
         MAX(k."content") FILTER (WHERE k."title" = 'Sobre a empresa') AS "description",
         MAX(k."content") FILTER (WHERE k."title" = 'Endereço') AS "address"
  FROM "AgentKnowledgeItem" AS k
  WHERE k."kind" = 'INFO'
    AND k."active" = true
    AND k."title" IN ('Sobre a empresa', 'Endereço')
    AND NULLIF(TRIM(k."content"), '') IS NOT NULL
  GROUP BY k."tenantId"
) AS src
WHERE src."tenantId" = c."tenantId"
  AND (c."description" IS NULL OR c."address" IS NULL);

-- Backfill 2: tenants SEM CompanyConfig mas com conteúdo legado ativo —
-- cria a linha (INCOMPLETE: o modal reabre e pede a revisão normal).
INSERT INTO "CompanyConfig"
  ("id", "tenantId", "status", "description", "address", "createdAt", "updatedAt")
SELECT gen_random_uuid(), src."tenantId", 'INCOMPLETE', src."description", src."address", now(), now()
FROM (
  SELECT k."tenantId",
         MAX(k."content") FILTER (WHERE k."title" = 'Sobre a empresa') AS "description",
         MAX(k."content") FILTER (WHERE k."title" = 'Endereço') AS "address"
  FROM "AgentKnowledgeItem" AS k
  WHERE k."kind" = 'INFO'
    AND k."active" = true
    AND k."title" IN ('Sobre a empresa', 'Endereço')
    AND NULLIF(TRIM(k."content"), '') IS NOT NULL
  GROUP BY k."tenantId"
) AS src
ON CONFLICT ("tenantId") DO NOTHING;

-- Legado desligado: a fonte canônica destes 2 títulos é o CompanyConfig —
-- o item INFO antigo ficaria invisível (tool exclui) e obsoleto.
UPDATE "AgentKnowledgeItem"
SET "active" = false,
    "updatedAt" = now()
WHERE "kind" = 'INFO'
  AND "title" IN ('Sobre a empresa', 'Endereço')
  AND "active" = true;
