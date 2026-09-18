import { NextResponse } from 'next/server';

import { recordReferralClick } from '@/lib/affiliate/affiliate-core';
import {
  createVisitorId,
  REFERRAL_COOKIE,
  signReferralCookie,
} from '@/lib/affiliate/referral-cookie';
import { getAffiliateSettings } from '@/lib/affiliate/settings';

export const dynamic = 'force-dynamic';

/**
 * Link público do afiliado (/indicacao/<code>, spec §6): registra o clique
 * e planta o cookie ASSINADO (HMAC-AUTH_SECRET) que será reivindicado no
 * cadastro. Código inválido, programa desligado ou afiliado desativado →
 * cookie NÃO é plantado e o usuário vai ao cadastro normalmente.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ code: string }> },
): Promise<Response> {
  const { code } = await params;
  const redirectTo = new URL('/registrar', request.url);

  // Formato estrito antes de qualquer trabalho (anti-injeção no cookie).
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(code)) {
    return NextResponse.redirect(redirectTo);
  }

  const visitorId = createVisitorId();
  const tracked = await recordReferralClick(code, visitorId);
  if (!tracked) {
    return NextResponse.redirect(redirectTo);
  }

  const authSecret = process.env.AUTH_SECRET;
  const settings = await getAffiliateSettings();
  const windowSeconds = settings.attributionWindowDays * 86400;
  const exp = Math.floor(Date.now() / 1000) + windowSeconds;
  const value = authSecret ? signReferralCookie({ code, visitorId, exp }, authSecret) : null;

  const response = NextResponse.redirect(redirectTo);
  if (value) {
    response.cookies.set(REFERRAL_COOKIE, value, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: windowSeconds,
    });
  }
  return response;
}
