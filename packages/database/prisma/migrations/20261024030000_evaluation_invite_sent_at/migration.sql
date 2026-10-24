-- AlterTable
-- sentAt marca o envio efetivo da pergunta de avaliação ao cliente:
-- (a) o worker não reenvia a pergunta a cada inbound; (b) a captura de
-- nota só aceita resposta de pergunta REALMENTE enviada (convite criado
-- mas nunca perguntado fica PENDING como "sem resposta", nunca vira nota).
ALTER TABLE "EvaluationInvite" ADD COLUMN "sentAt" TIMESTAMP(3);
