-- CreateIndex
-- Lookup do webhook por hash do segredo (autenticação da Evolution),
-- mesmo padrão do verifyTokenHash da Meta.
CREATE UNIQUE INDEX "EvolutionInstance_webhookSecretHash_key" ON "EvolutionInstance"("webhookSecretHash");
