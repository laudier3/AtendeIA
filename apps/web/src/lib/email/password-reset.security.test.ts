/**
 * Segurança da recuperação de senha (Fase 8, spec §5/§7/§30/§31):
 * pedido honesto sem mailer (nenhum token é cunhado — superfície zero),
 * single-use real do token, revogação TOTAL de sessões, expiração,
 * isolamento entre usuários (token de A nunca toca B) e rate limit por
 * token — anti brute-force mesmo com token VÁLIDO. Fecha com a varredura
 * LGPD: o token cru jamais persiste em banco, EmailLog ou AuditLog.
 *
 * Banco REAL (projeto `security`, globalSetup exige Postgres + Redis).
 * Mock mínimo: `server-only` (não-React). Sem RESEND_* no ambiente —
 * EmailLog vira NOT_CONFIGURED sem tocar fila/rede; nenhum fetch.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { hashPassword, prisma, verifyPassword } from '@smartatende/database';
import { hashToken } from '@/lib/email/tokens';
import { requestPasswordReset, resetPassword, validateResetToken } from '@/lib/email/flows';
import { checkResetTokenRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit';

const runId = randomUUID().slice(0, 8);
const NEW_PASSWORD = 'NovaSenha@123';

let userAId = '';
let userBId = '';
const createdUserIds: string[] = [];

beforeAll(async () => {
  // Mailer AUSENTE de propósito: pedidos degradam honestamente e o
  // PASSWORD_CHANGED vira NOT_CONFIGURED no EmailLog (sem fila/rede).
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_FROM;

  const [userA, userB] = await Promise.all([
    prisma.user.create({
      data: {
        email: `reset-a-${runId}@teste.local`,
        name: 'Reset A',
        passwordHash: await hashPassword('SenhaA@123'),
      },
    }),
    prisma.user.create({
      data: {
        email: `reset-b-${runId}@teste.local`,
        name: 'Reset B',
        passwordHash: await hashPassword('SenhaB@123'),
      },
    }),
  ]);
  userAId = userA.id;
  userBId = userB.id;
  createdUserIds.push(userA.id, userB.id);
});

afterAll(async () => {
  for (const id of createdUserIds) {
    await prisma.passwordResetToken.deleteMany({ where: { userId: id } });
    await prisma.emailLog.deleteMany({ where: { userId: id } });
    await prisma.auditLog.deleteMany({ where: { userId: id } });
  }
  await prisma.session.deleteMany({ where: { userId: { in: createdUserIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.$disconnect();
});

/** Cria um token de reset VÁLIDO (como o fluxo faria) para o usuário. */
async function mintToken(userId: string, expiresInMs = 60 * 60 * 1000): Promise<string> {
  const token = randomUUID().replace(/-/g, '');
  await prisma.passwordResetToken.create({
    data: {
      tokenHash: hashToken(token),
      userId,
      expiresAt: new Date(Date.now() + expiresInMs),
    },
  });
  return token;
}

describe('recuperação de senha — segurança', () => {
  it('sem mailer: pedido é honesto e nenhum token é cunhado (superfície zero)', async () => {
    const tokensBefore = await prisma.passwordResetToken.count();
    const logsBefore = await prisma.emailLog.count({ where: { userId: userAId } });

    // Honesto: a página avisa "não configurado" em vez de fingir sucesso.
    expect(await requestPasswordReset(`reset-a-${runId}@teste.local`)).toBe('not-configured');

    // Nada persiste — sem mailer não há elo de ataque por reset.
    expect(await prisma.passwordResetToken.count()).toBe(tokensBefore);
    expect(await prisma.emailLog.count({ where: { userId: userAId } })).toBe(logsBefore);
  });

  it('token é single-use: consumo válido, reuso negado (reset e validação)', async () => {
    const token = await mintToken(userAId);

    expect(await validateResetToken(token)).toBe(true);
    expect(await resetPassword(token, NEW_PASSWORD)).toBe('ok');

    const updated = await prisma.user.findUniqueOrThrow({ where: { id: userAId } });
    expect(await verifyPassword(updated.passwordHash ?? '', NEW_PASSWORD)).toBe(true);
    expect(await verifyPassword(updated.passwordHash ?? '', 'SenhaA@123')).toBe(false);

    // Reuso do mesmo token nunca redefine de novo.
    expect(await resetPassword(token, NEW_PASSWORD)).toBe('invalid');
    expect(await validateResetToken(token)).toBe(false);
  });

  it('reset revoga TODAS as sessões do usuário (spec §7)', async () => {
    await prisma.session.createMany({
      data: [
        {
          tokenHash: hashToken(`sec-s1-${runId}`),
          userId: userAId,
          expiresAt: new Date(Date.now() + 60_000),
        },
        {
          tokenHash: hashToken(`sec-s2-${runId}`),
          userId: userAId,
          expiresAt: new Date(Date.now() + 60_000),
        },
      ],
    });
    expect(await prisma.session.count({ where: { userId: userAId } })).toBe(2);

    const token = await mintToken(userAId);
    expect(await resetPassword(token, 'OutraSenha@456')).toBe('ok');

    // Sessão vazada junto com o token deixa de funcionar — revogação total.
    expect(await prisma.session.count({ where: { userId: userAId } })).toBe(0);
  });

  it('token expirado nunca redefine a senha', async () => {
    const token = await mintToken(userBId, -1000); // já expirou
    const before = await prisma.user.findUniqueOrThrow({ where: { id: userBId } });

    expect(await validateResetToken(token)).toBe(false);
    expect(await resetPassword(token, NEW_PASSWORD)).toBe('invalid');

    const after = await prisma.user.findUniqueOrThrow({ where: { id: userBId } });
    expect(after.passwordHash).toBe(before.passwordHash);
  });

  it('token de um usuário não toca a senha de outro (isolamento)', async () => {
    const token = await mintToken(userBId);
    const aBefore = await prisma.user.findUniqueOrThrow({ where: { id: userAId } });

    expect(await resetPassword(token, NEW_PASSWORD)).toBe('ok');

    // A senha de A permanece intacta.
    const aAfter = await prisma.user.findUniqueOrThrow({ where: { id: userAId } });
    expect(aAfter.passwordHash).toBe(aBefore.passwordHash);
  });

  it('rate limit por token bloqueia força bruta mesmo com token VÁLIDO', async () => {
    const token = await mintToken(userBId);
    const tokenHash = hashToken(token);

    for (let i = 0; i < 5; i++) {
      await checkResetTokenRateLimit(tokenHash);
    }
    // 6ª tentativa (senha por senha) cai no limite antes de consumir o token.
    await expect(checkResetTokenRateLimit(tokenHash)).rejects.toBeInstanceOf(
      FixedWindowRateLimitError,
    );
    expect(await validateResetToken(token)).toBe(true); // token intacto
  });

  it('varredura LGPD: token cru nunca persiste em banco, EmailLog ou AuditLog', async () => {
    const token = await mintToken(userBId);
    expect(await resetPassword(token, NEW_PASSWORD)).toBe('ok');

    const tokenRow = await prisma.passwordResetToken.findUniqueOrThrow({
      where: { tokenHash: hashToken(token) },
    });
    // Banco guarda APENAS o sha256 (spec §31).
    expect(tokenRow.tokenHash).toBe(hashToken(token));
    expect(tokenRow.tokenHash).not.toBe(token);

    // Nenhuma linha relacionada ao usuário carrega o token cru.
    const [emailLogs, audits, sessions] = await Promise.all([
      prisma.emailLog.findMany({ where: { userId: userBId } }),
      prisma.auditLog.findMany({ where: { userId: userBId } }),
      prisma.session.findMany({ where: { userId: userBId } }),
    ]);
    expect(JSON.stringify(emailLogs)).not.toContain(token);
    expect(JSON.stringify(audits)).not.toContain(token);
    expect(JSON.stringify(sessions)).not.toContain(token);
    // E o token nem mesmo aparece "com folga" (com hífens etc.) — o UUID
    // original foi gerado sem hífens; cobrir a variante com hífens evita
    // falso negativo de uma normalização hipotética.
    const dashed = `${token.slice(0, 8)}-${token.slice(8, 12)}-${token.slice(12, 16)}-${token.slice(16, 20)}-${token.slice(20)}`;
    expect(JSON.stringify(emailLogs)).not.toContain(dashed);
  });
});
