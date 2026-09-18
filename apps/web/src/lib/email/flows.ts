// ─── Fluxos de e-mail com estado (server-only) ───────────────────
// Orchestram templates + tokens + sendEmail. O envio em si nunca lança
// (EmailService), mas a criação de TOKENS toca o banco — por isso estes
// fluxos também nunca lançam: falha vira log, o chamador segue (um
// e-mail jamais derruba registro/login).

import 'server-only';

import { hashPassword, prisma } from '@smartatende/database';
import { getBaseUrl, isMailerConfigured } from '@/lib/email/config';
import { sendEmail } from '@/lib/email/service';
import { claimToken, generateEmailToken, hashToken, isExpired } from '@/lib/email/tokens';

const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24h (spec §5)
const PASSWORD_RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 60min (spec §5)

/** Envia o e-mail de confirmação com token novo (24h, hash-only). */
export async function sendVerificationEmail(params: {
  userId: string;
  name: string;
  email: string;
  tenantId: string;
}): Promise<void> {
  try {
    const token = generateEmailToken();
    await prisma.emailVerificationToken.create({
      data: {
        tokenHash: hashToken(token),
        userId: params.userId,
        expiresAt: new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS),
      },
    });

    await sendEmail({
      template: 'verifyEmail',
      data: {
        name: params.name,
        verifyLink: `${getBaseUrl()}/api/auth/confirmar-email?token=${token}`,
      },
      to: params.email,
      tenantId: params.tenantId,
      userId: params.userId,
    });
  } catch (error) {
    console.error('[email] falha no envio do e-mail de confirmação:', error);
  }
}

/**
 * Consome o token de confirmação (single-use atômico) e marca o e-mail
 * como verificado. Retorna 'ok' ou 'invalid' — nunca lança.
 */
export async function confirmEmailVerification(token: string): Promise<'ok' | 'invalid'> {
  try {
    const userId = await claimToken(prisma.emailVerificationToken, hashToken(token));
    if (!userId) return 'invalid';

    await prisma.user.update({
      where: { id: userId },
      data: { emailVerifiedAt: new Date() },
    });
    await prisma.auditLog.create({
      data: { action: 'user.email_verified', userId },
    });
    return 'ok';
  } catch (error) {
    console.error('[email] falha ao confirmar e-mail:', error);
    return 'invalid';
  }
}

/** Gate de login: bloqueia não-verificados só com o mailer configurado. */
export function isLoginBlocked(user: { emailVerifiedAt: Date | null }): boolean {
  return isMailerConfigured() && !user.emailVerifiedAt;
}

/**
 * Reenvia o e-mail de confirmação. Anti-enumeração: responde 'sent' tanto
 * para e-mail desconhecido quanto para já verificado (nada acontece);
 * 'not-configured' é a exceção honesta (falha-fechada padrão do projeto).
 */
export async function resendVerification(email: string): Promise<'sent' | 'not-configured'> {
  if (!isMailerConfigured()) return 'not-configured';

  try {
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, name: true, emailVerifiedAt: true },
    });
    if (!user || user.emailVerifiedAt) return 'sent';

    // Token NOVO a cada reenvio — links antigos continuam válidos até a
    // expiração; o single-use impede consumo duplo.
    const token = generateEmailToken();
    await prisma.emailVerificationToken.create({
      data: {
        tokenHash: hashToken(token),
        userId: user.id,
        expiresAt: new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS),
      },
    });

    await sendEmail({
      template: 'verifyEmail',
      data: {
        name: user.name,
        verifyLink: `${getBaseUrl()}/api/auth/confirmar-email?token=${token}`,
      },
      to: email,
      userId: user.id,
    });
    return 'sent';
  } catch (error) {
    console.error('[email] falha no reenvio da confirmação:', error);
    return 'not-configured';
  }
}

// ─── Recuperação de senha (spec §5/§7) ───────────────────────────

/**
 * Pedido de recuperação. Anti-enumeração: 'sent' tanto para e-mail
 * desconhecido quanto para usuário sem senha (nenhum token/EmailLog é
 * criado); 'not-configured' é a exceção honesta sem mailer.
 */
export async function requestPasswordReset(email: string): Promise<'sent' | 'not-configured'> {
  if (!isMailerConfigured()) return 'not-configured';

  try {
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, name: true, passwordHash: true },
    });
    // Sem conta ou sem senha (ex.: convidado): nada a fazer, nada gravado.
    if (!user?.passwordHash) return 'sent';

    const token = generateEmailToken();
    await prisma.passwordResetToken.create({
      data: {
        tokenHash: hashToken(token),
        userId: user.id,
        expiresAt: new Date(Date.now() + PASSWORD_RESET_TOKEN_TTL_MS),
      },
    });

    await sendEmail({
      template: 'passwordReset',
      data: {
        name: user.name,
        resetLink: `${getBaseUrl()}/redefinir-senha?token=${token}`,
      },
      to: email,
      userId: user.id,
    });
    return 'sent';
  } catch (error) {
    console.error('[email] falha no pedido de recuperação de senha:', error);
    return 'not-configured';
  }
}

/**
 * Redefine a senha consumindo o token (single-use): atualiza o hash,
 * REVOGA TODAS as sessões do usuário (spec §7) e avisa por e-mail.
 * Retorna 'ok' ou 'invalid' — nunca lança.
 */
export async function resetPassword(token: string, newPassword: string): Promise<'ok' | 'invalid'> {
  try {
    const userId = await claimToken(prisma.passwordResetToken, hashToken(token));
    if (!userId) return 'invalid';

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true },
    });
    if (!user) return 'invalid';

    const passwordHash = await hashPassword(newPassword);
    await prisma.$transaction([
      prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
      // Revogação total: um token vazado deixa de valer junto com todas as
      // sessões existentes (spec §7).
      prisma.session.deleteMany({ where: { userId } }),
    ]);

    await prisma.auditLog.create({
      data: { action: 'user.password_changed', userId },
    });

    void sendEmail({
      template: 'passwordChanged',
      data: { name: user.name },
      to: user.email,
      userId,
    });
    return 'ok';
  } catch (error) {
    console.error('[email] falha ao redefinir senha:', error);
    return 'invalid';
  }
}

/**
 * Validação de exibição da página /redefinir-senha: token presente, não
 * usado e não expirado — NÃO consome (o consumo é só no submit).
 */
export async function validateResetToken(token: string): Promise<boolean> {
  if (!token) return false;
  try {
    const row = await prisma.passwordResetToken.findUnique({
      where: { tokenHash: hashToken(token) },
      select: { usedAt: true, expiresAt: true },
    });
    return Boolean(row && !row.usedAt && !isExpired(row.expiresAt));
  } catch (error) {
    console.error('[email] falha ao validar token de reset:', error);
    return false;
  }
}
