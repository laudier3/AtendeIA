import { NextResponse } from 'next/server';

import { requireAffiliateApi } from '@/lib/affiliate/api-guard';

export const dynamic = 'force-dynamic';

/** Link público de indicação montado no servidor (origem da requisição). */
export async function GET(request: Request): Promise<Response> {
  const auth = await requireAffiliateApi();
  if (auth instanceof NextResponse) return auth;

  const origin = new URL(request.url).origin;
  return NextResponse.json({
    code: auth.affiliate.code,
    link: `${origin}/indicacao/${auth.affiliate.code}`,
    refLink: `${origin}/registrar?ref=${auth.affiliate.code}`,
  });
}
