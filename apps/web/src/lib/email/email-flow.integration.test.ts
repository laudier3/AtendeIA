/**
 * Fluxo central de e-mail (Fase 8): confirmação de e-mail ponta a ponta
 * com worker de TESTE drenando a fila real `emails` (o worker de dev fica
 * parado durante integration), fetch SEMPRE mockado com o transporte
 * capturado (nenhum teste encosta em api.resend.com) e banco REAL.
 *
 * O token é extraído do HTML capturado do fetch e consumido via
 * GET /api/auth/confirmar-email com Request real — incluindo reuso
 * (single-use, spec §7) e expiração. O gate isLoginBlocked degrada
 * honestamente sem RESEND no ambiente.
 *
 * Projeto `integration` do Vitest (globalSetup exige Postgres + Redis).
 */
import { randomUUID } from 'node:crypto';
import { QUEUES } from '@smartatende/config';
import { Queue, Worker } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { hashPassword, prisma, verifyPassword } from '@smartatende/database';
import { GET } from '@/app/api/auth/confirmar-email/route';
import { GET as GETLoginAlias } from '@/app/login/route';
import { hashToken } from '@/lib/email/tokens';
import {
  isLoginBlocked,
  requestPasswordReset,
  resetPassword,
  sendVerificationEmail,
  validateResetToken,
} from '@/lib/email/flows';
import {
  checkPasswordResetRateLimit,
  checkResetTokenRateLimit,
  FixedWindowRateLimitError,
} from '@/lib/rate-limit';
import { createRedisConnection } from '@/lib/redis';
import { createEmailProcessor } from '@/worker/email-processor';

const runId = randomUUID().slice(0, 8);
const ORIGINAL_RESEND_KEY = process.env.RESEND_API_KEY ?? null;
const ORIGINAL_RESEND_FROM = process.env.RESEND_FROM ?? null;
const APP_ORIGIN = 'http://localhost:3100';

const connection = createRedisConnection(process.env.REDIS_URL ?? '');
// Worker de teste na fila REAL `emails` — é o dreno do fluxo completo
// (service → fila → processador). DLQ própria do teste.
const dlq = new Queue(`emails-dlq-test-${runId}`, { connection });
const worker = new Worker(QUEUES.emails, createEmailProcessor({ dlq }), {
  connection,
  concurrency: 1,
});
worker.on('failed', (job, err) => {
  console.error(`[teste] job ${job?.id ?? '?'} falhou:`, err);
});

interface CapturedSend {
  url: string;
  body: { from: string; to: string[]; subject: string; html: string };
}
const capturedSends: CapturedSend[] = [];

let tenantId = '';
let userId = '';
const EMAIL = `verifica-${runId}@exemplo.com`;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function waitForEmailStatus(emailLogId: string, status: string): Promise<void> {
  await vi.waitFor(
    async () => {
      const log = await prisma.emailLog.findUniqueOrThrow({ where: { id: emailLogId } });
      expect(log.status).toBe(status);
    },
    { timeout: 10_000, interval: 100 },
  );
}

beforeAll(async () => {
  process.env.RESEND_API_KEY = `re_test_${runId}`;
  process.env.RESEND_FROM = 'smartatende <teste@exemplo.com>';

  // Nenhum job de teste pode sobrar para o worker de dev.
  const realEmails = new Queue(QUEUES.emails, { connection });
  const realDlq = new Queue(QUEUES.emailsDlq, { connection });
  await realEmails.obliterate({ force: true });
  await realDlq.obliterate({ force: true });
  await realEmails.close();
  await realDlq.close();

  const starter = await prisma.plan.findUniqueOrThrow({ where: { code: 'STARTER' } });
  const tenant = await prisma.tenant.create({
    data: { slug: `emailflow-${runId}`, name: 'Email Flow', planId: starter.id },
  });
  tenantId = tenant.id;
  const user = await prisma.user.create({
    data: { email: EMAIL, name: 'Pessoa Teste' },
  });
  userId = user.id;
  await prisma.userTenant.create({
    data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' },
  });
});

afterAll(async () => {
  await worker.close();
  await dlq.obliterate({ force: true });
  await dlq.close();

  // Obliterar de novo: proteção pós-teste idem beforeAll.
  const realEmails = new Queue(QUEUES.emails, { connection });
  const realDlq = new Queue(QUEUES.emailsDlq, { connection });
  await realEmails.obliterate({ force: true });
  await realDlq.obliterate({ force: true });
  await realEmails.close();
  await realDlq.close();

  await prisma.emailVerificationToken.deleteMany({ where: { userId } });
  await prisma.emailLog.deleteMany({ where: { tenantId } });
  await prisma.userTenant.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.tenant.deleteMany({ where: { id: tenantId } });

  if (ORIGINAL_RESEND_KEY) process.env.RESEND_API_KEY = ORIGINAL_RESEND_KEY;
  else delete process.env.RESEND_API_KEY;
  if (ORIGINAL_RESEND_FROM) process.env.RESEND_FROM = ORIGINAL_RESEND_FROM;
  else delete process.env.RESEND_FROM;

  connection.quit();
  await prisma.$disconnect();
});

describe('confirmação de e-mail (fluxo completo)', () => {
  it('envia o link, confirma via rota real e bloqueia o reuso do token', async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      capturedSends.push({
        url: String(url),
        body: JSON.parse(String(init.body)) as CapturedSend['body'],
      });
      return jsonResponse({ id: 'res_verify' });
    });
    vi.stubGlobal('fetch', fetchMock);

    await sendVerificationEmail({ userId, name: 'Pessoa Teste', email: EMAIL, tenantId });

    // EmailLog PENDING criado pelo serviço; o worker de teste envia.
    const log = await prisma.emailLog.findFirstOrThrow({
      where: { template: 'VERIFY_EMAIL', to: EMAIL },
      orderBy: { createdAt: 'desc' },
    });
    expect(log.status).toBe('PENDING');
    await waitForEmailStatus(log.id, 'SENT');

    // Transporte capturado: remetente do env, destinatário e o token no HTML.
    expect(capturedSends).toHaveLength(1);
    const captured = capturedSends[0];
    if (!captured) throw new Error('nenhum envio capturado');
    expect(captured.url).toBe('https://api.resend.com/emails');
    expect(captured.body.from).toBe('smartatende <teste@exemplo.com>');
    expect(captured.body.to).toEqual([EMAIL]);
    expect(captured.body.subject).toBe('Confirme seu e-mail na smartatende');

    const tokenMatch = captured.body.html.match(/confirmar-email\?token=([A-Za-z0-9_-]+)/);
    expect(tokenMatch).not.toBeNull();
    const token = tokenMatch?.[1] ?? '';

    // Token hash-only no banco (LGPD, spec §31).
    expect(
      await prisma.emailVerificationToken.count({ where: { tokenHash: hashToken(token) } }),
    ).toBe(1);

    // Link real → 307 para /login?confirmacao=ok + efeitos persistidos.
    const response = await GET(
      new Request(`${APP_ORIGIN}/api/auth/confirmar-email?token=${token}`),
    );
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/login?confirmacao=ok');

    const verified = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(verified.emailVerifiedAt).not.toBeNull();
    expect(isLoginBlocked(verified)).toBe(false);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'user.email_verified', userId },
    });
    expect(audit).not.toBeNull();

    // Reuso do mesmo token → invalida (single-use, spec §7).
    const reused = await GET(new Request(`${APP_ORIGIN}/api/auth/confirmar-email?token=${token}`));
    expect(reused.status).toBe(307);
    expect(reused.headers.get('location')).toContain('/login?confirmacao=invalida');

    // Log de envio ficou SENT com o id do provedor.
    const sentLog = await prisma.emailLog.findUniqueOrThrow({ where: { id: log.id } });
    expect(sentLog.providerMessageId).toBe('res_verify');
    expect(sentLog.error).toBeNull();
  });

  it('token expirado → invalida e usuário segue não verificado', async () => {
    const user = await prisma.user.create({
      data: { email: `expirado-${runId}@exemplo.com`, name: 'Expirado' },
    });
    const token = randomUUID().replace(/-/g, '');
    await prisma.emailVerificationToken.create({
      data: {
        tokenHash: hashToken(token),
        userId: user.id,
        expiresAt: new Date(Date.now() - 1000), // já expirou
      },
    });

    const response = await GET(
      new Request(`${APP_ORIGIN}/api/auth/confirmar-email?token=${token}`),
    );
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/login?confirmacao=invalida');

    const unchanged = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(unchanged.emailVerifiedAt).toBeNull();

    await prisma.emailVerificationToken.deleteMany({ where: { userId: user.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  });

  it('token inexistente → invalida', async () => {
    const response = await GET(
      new Request(`${APP_ORIGIN}/api/auth/confirmar-email?token=nao-existe-${runId}`),
    );
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toContain('/login?confirmacao=invalida');
  });

  it('/login é alias de /entrar e preserva a query', async () => {
    const response = await GETLoginAlias(
      new Request(`${APP_ORIGIN}/login?confirmacao=ok&google=erro`),
    );
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(
      `${APP_ORIGIN}/entrar?confirmacao=ok&google=erro`,
    );
  });

  it('gate degrada honestamente sem mailer configurado', async () => {
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM;
    try {
      // Sem RESEND o login NUNCA é bloqueado — fluxo antigo intacto.
      expect(isLoginBlocked({ emailVerifiedAt: null })).toBe(false);
    } finally {
      process.env.RESEND_API_KEY = `re_test_${runId}`;
      process.env.RESEND_FROM = 'smartatende <teste@exemplo.com>';
    }
  });
});

describe('recuperação de senha (fluxo completo)', () => {
  const RESET_EMAIL = `reset-${runId}@exemplo.com`;
  const NEW_PASSWORD = 'NovaSenha@123';
  // IP por run: a chave de rate limit por IP não colide entre execuções.
  const resetIp = `10.${parseInt(runId.slice(0, 2), 16)}.${parseInt(runId.slice(2, 4), 16)}.${parseInt(runId.slice(4, 6), 16)}`;
  let resetUserId = '';

  afterAll(async () => {
    if (resetUserId) {
      await prisma.passwordResetToken.deleteMany({ where: { userId: resetUserId } });
      await prisma.emailLog.deleteMany({ where: { userId: resetUserId } });
      await prisma.auditLog.deleteMany({ where: { userId: resetUserId } });
      await prisma.user.deleteMany({ where: { id: resetUserId } });
    }
  });

  it('pedido → link no e-mail → reset revoga sessões e avisa (single-use + LGPD)', async () => {
    // Usuário com senha + duas sessões ativas (revogação total, spec §7).
    const user = await prisma.user.create({
      data: {
        email: RESET_EMAIL,
        name: 'Pessoa Reset',
        passwordHash: await hashPassword('SenhaAntiga@123'),
      },
    });
    resetUserId = user.id;
    await prisma.session.createMany({
      data: [
        {
          tokenHash: hashToken(`s1-${runId}`),
          userId: user.id,
          expiresAt: new Date(Date.now() + 60_000),
        },
        {
          tokenHash: hashToken(`s2-${runId}`),
          userId: user.id,
          expiresAt: new Date(Date.now() + 60_000),
        },
      ],
    });

    const sendsBefore = capturedSends.length;
    // Escopado ao usuário do teste: outros arquivos do projeto integration
    // rodam em paralelo no mesmo banco e também criam tokens.
    const tokensBefore = await prisma.passwordResetToken.count({ where: { userId: user.id } });

    const result = await requestPasswordReset(RESET_EMAIL);
    expect(result).toBe('sent');

    // EmailLog PASSWORD_RESET criado pelo serviço e enviado pelo worker.
    const log = await prisma.emailLog.findFirstOrThrow({
      where: { template: 'PASSWORD_RESET', to: RESET_EMAIL },
      orderBy: { createdAt: 'desc' },
    });
    await waitForEmailStatus(log.id, 'SENT');

    // Link real no HTML capturado do transporte.
    const sent = capturedSends.slice(sendsBefore);
    expect(sent).toHaveLength(1);
    const captured = sent[0];
    if (!captured) throw new Error('nenhum envio capturado');
    expect(captured.body.subject).toBe('Recuperação de senha — smartatende');
    const tokenMatch = captured.body.html.match(/redefinir-senha\?token=([A-Za-z0-9_-]+)/);
    expect(tokenMatch).not.toBeNull();
    const token = tokenMatch?.[1] ?? '';

    // Banco guarda APENAS o sha256 do token (LGPD §31).
    expect(await prisma.passwordResetToken.count({ where: { tokenHash: hashToken(token) } })).toBe(
      1,
    );
    expect(await prisma.passwordResetToken.count({ where: { userId: user.id } })).toBe(
      tokensBefore + 1,
    );

    // Validação de exibição não consome o token.
    expect(await validateResetToken(token)).toBe(true);

    // Reset efetivo: senha nova confere, TODAS as sessões caem, audit.
    expect(await resetPassword(token, NEW_PASSWORD)).toBe('ok');

    const updated = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(await verifyPassword(updated.passwordHash ?? '', NEW_PASSWORD)).toBe(true);
    expect(await verifyPassword(updated.passwordHash ?? '', 'SenhaAntiga@123')).toBe(false);
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
    expect(
      await prisma.auditLog.count({ where: { action: 'user.password_changed', userId: user.id } }),
    ).toBe(1);

    // Token consumido: reuso falha no reset E na validação de exibição.
    expect(await resetPassword(token, NEW_PASSWORD)).toBe('invalid');
    expect(await validateResetToken(token)).toBe(false);

    // Aviso PASSWORD_CHANGED enfileirado e enviado.
    const changedLog = await prisma.emailLog.findFirstOrThrow({
      where: { template: 'PASSWORD_CHANGED', to: RESET_EMAIL },
      orderBy: { createdAt: 'desc' },
    });
    await waitForEmailStatus(changedLog.id, 'SENT');

    // Varredura LGPD: token cru nunca persiste em EmailLog nem AuditLog.
    const [resetRow, changedRow] = await Promise.all([
      prisma.emailLog.findUniqueOrThrow({ where: { id: log.id } }),
      prisma.emailLog.findUniqueOrThrow({ where: { id: changedLog.id } }),
    ]);
    expect(JSON.stringify(resetRow)).not.toContain(token);
    expect(JSON.stringify(changedRow)).not.toContain(token);
    const audits = await prisma.auditLog.findMany({ where: { userId: user.id } });
    expect(JSON.stringify(audits)).not.toContain(token);
    const tokenRow = await prisma.passwordResetToken.findUniqueOrThrow({
      where: { tokenHash: hashToken(token) },
    });
    expect(tokenRow.tokenHash).not.toBe(token);
  });

  it('e-mail desconhecido → resposta genérica sem gravar nada', async () => {
    const unknown = `ninguem-${runId}@exemplo.com`;
    const tokensBefore = await prisma.passwordResetToken.count();
    const logsBefore = await prisma.emailLog.count({ where: { to: unknown } });

    expect(await requestPasswordReset(unknown)).toBe('sent');

    // Anti-enumeração: nenhum token nem EmailLog para e-mail inexistente.
    expect(await prisma.passwordResetToken.count()).toBe(tokensBefore);
    expect(await prisma.emailLog.count({ where: { to: unknown } })).toBe(logsBefore);
  });

  it('token expirado → inválido na validação e no reset', async () => {
    const user = await prisma.user.create({
      data: {
        email: `reset-exp-${runId}@exemplo.com`,
        name: 'Reset Expirado',
        passwordHash: await hashPassword('Senha@123'),
      },
    });
    const token = randomUUID().replace(/-/g, '');
    await prisma.passwordResetToken.create({
      data: {
        tokenHash: hashToken(token),
        userId: user.id,
        expiresAt: new Date(Date.now() - 1000), // já expirou
      },
    });

    expect(await validateResetToken(token)).toBe(false);
    expect(await resetPassword(token, NEW_PASSWORD)).toBe('invalid');

    await prisma.passwordResetToken.deleteMany({ where: { userId: user.id } });
    await prisma.user.deleteMany({ where: { id: user.id } });
  });

  it('rate limit: 4º pedido de recuperação no mesmo e-mail/IP é bloqueado', async () => {
    const email = `rl-${runId}@exemplo.com`;
    for (let i = 0; i < 3; i++) {
      await checkPasswordResetRateLimit(email, resetIp);
    }
    await expect(checkPasswordResetRateLimit(email, resetIp)).rejects.toBeInstanceOf(
      FixedWindowRateLimitError,
    );
  });

  it('rate limit do token: 6ª tentativa no mesmo token é bloqueada', async () => {
    const tokenHash = hashToken(`tentativas-${runId}`);
    for (let i = 0; i < 5; i++) {
      await checkResetTokenRateLimit(tokenHash);
    }
    await expect(checkResetTokenRateLimit(tokenHash)).rejects.toBeInstanceOf(
      FixedWindowRateLimitError,
    );
  });
});
