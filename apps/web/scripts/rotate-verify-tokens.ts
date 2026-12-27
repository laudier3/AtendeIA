/**
 * Rotaciona os tokens de VERIFICAÇÃO de webhook de todas as conexões
 * WhatsApp. Contexto: antes da correção de segurança (dez/2026), a tela
 * de Integrações exibia o token em texto — todos os tokens exibidos são
 * considerados VAZADOS e precisam ser trocados.
 *
 * Para cada conexão:
 *   1. gera token novo (base64url 32 chars) e grava encriptado + hash;
 *   2. registra a rotação na auditoria (sem secrets);
 *   3. tenta re-inscrever o webhook na Meta com o token novo (melhor
 *      esforço — sem credenciais do app, o dono usa o botão "Revelar"
 *      no painel para atualizar manualmente no painel da Meta).
 *
 * Uso (na VPS, dentro do container web — env já injetado):
 *   docker exec smartatende-web-1 npx tsx scripts/rotate-verify-tokens.ts
 *
 * Reexecutar é seguro: gera tokens novos de novo (não há como "voltar").
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

async function main(): Promise<void> {
  // Carregamento OPCIONAL do .env (o pacote dotenv não existe no
  // container web — lá o env já vem injetado pelo docker).
  try {
    const { config: loadDotenv } = await import('dotenv');
    let dir = process.cwd();
    for (let i = 0; i < 4; i++) {
      const candidate = path.join(dir, '.env');
      if (fs.existsSync(candidate)) {
        loadDotenv({ path: candidate });
        break;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // Sem dotenv: segue com o env do processo (container docker).
  }

  const { prisma } = await import('@smartatende/database');
  const { encryptSecret, hashVerifyToken } = await import('@/lib/whatsapp/crypto');
  const { configureWebhookAutomatically } = await import('@/lib/whatsapp/meta-app');

  const AUTH_SECRET = process.env.AUTH_SECRET;
  if (!AUTH_SECRET) {
    console.error('ERRO: AUTH_SECRET ausente — a rotação não pode encriptar o token novo.');
    process.exit(1);
  }
  const BASE_URL = (process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? '').replace(
    /\/$/,
    '',
  );

  const connections = await prisma.whatsAppConnection.findMany({
    where: { verifyTokenEncrypted: { not: null } },
    select: { id: true, tenantId: true, businessAccountId: true, displayName: true },
  });

  let rotated = 0;
  let resubscribed = 0;
  for (const connection of connections) {
    const token = randomBytes(24).toString('base64url');
    await prisma.whatsAppConnection.update({
      where: { id: connection.id },
      data: {
        verifyTokenEncrypted: encryptSecret(token, AUTH_SECRET),
        verifyTokenHash: hashVerifyToken(token),
      },
    });
    await prisma.auditLog.create({
      data: {
        action: 'integration.verify_token_rotated',
        tenantId: connection.tenantId,
        metadata: { connectionId: connection.id, reason: 'exposicao_em_tela' },
      },
    });
    rotated += 1;

    if (BASE_URL) {
      try {
        await configureWebhookAutomatically({
          wabaId: connection.businessAccountId,
          callbackUrl: `${BASE_URL}/api/webhooks/whatsapp/${connection.id}`,
          verifyToken: token,
        });
        resubscribed += 1;
        console.log(
          `✔ ${connection.displayName ?? connection.id}: webhook re-inscrito na Meta com o token novo`,
        );
      } catch (error) {
        console.warn(
          `⚠ ${connection.displayName ?? connection.id}: webhook automático falhou — ` +
            `o dono atualiza manualmente pelo painel (Revelar) se precisar. Causa: ${
              error instanceof Error ? error.message : String(error)
            }`,
        );
      }
    } else {
      console.warn(
        `⚠ ${connection.displayName ?? connection.id}: APP_URL ausente — pulou re-inscrição`,
      );
    }
  }

  console.log(
    `Rotação concluída: ${rotated} token(s) trocado(s), ${resubscribed} webhook(s) re-inscrito(s) na Meta.`,
  );
  await prisma.$disconnect();
}

main().catch((error: unknown) => {
  console.error('ERRO na rotação:', error instanceof Error ? error.message : error);
  process.exit(1);
});
