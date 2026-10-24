import { NextResponse } from 'next/server';

import {
  detectImageType,
  PROFESSIONAL_PHOTO_MAX_BYTES,
  saveProfessionalPhoto,
} from '@/lib/agenda/professional-photos';
import { getCurrentUser } from '@/lib/auth';
import { enforceFixedWindowRateLimit, FixedWindowRateLimitError } from '@/lib/rate-limit-service';

export const dynamic = 'force-dynamic';

/**
 * Upload da foto do profissional (aba "Enviar imagem do dispositivo").
 * O arquivo é validado no BACKEND de verdade: tamanho (2MB), tipo REAL
 * por magic bytes (a extensão/type do client não valem nada) e só
 * JPG/PNG/WebP. O arquivo nasce em /uploads/professionals/{tenantId}/
 * (volume do compose em produção — persiste entre deploys) com nome
 * aleatório; a URL volta para o form gravar junto do cadastro/edição.
 * Upload desvinculado do profissional: o arquivo vira órfão se o usuário
 * abandonar o form sem salvar — aceitável (nome imprevisível, limite de
 * tamanho e rate limit por tenant protegem o volume).
 * Rate limit: 20 uploads/h por tenant (uma substituição = 1 upload).
 */

const PHOTO_UPLOAD_LIMIT = 20; // uploads por janela, por tenant
const PHOTO_UPLOAD_WINDOW_SECONDS = 60 * 60; // 1 hora
/** Teto antes de ler o body: 2MB + folga de 64KB (multipart overhead). */
const PHOTO_REQUEST_MAX_BYTES = PROFESSIONAL_PHOTO_MAX_BYTES + 64 * 1024;

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sessão expirada. Entre novamente.' }, { status: 401 });
  }
  const tenantId = user.tenant.id;

  try {
    await enforceFixedWindowRateLimit(
      `ratelimit:professional-photo:${tenantId}`,
      PHOTO_UPLOAD_LIMIT,
      PHOTO_UPLOAD_WINDOW_SECONDS,
    );
  } catch (error) {
    if (error instanceof FixedWindowRateLimitError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    throw error;
  }

  // Recusa cedo corpos obviamente grandes demais (sem ler tudo em RAM).
  const contentLength = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > PHOTO_REQUEST_MAX_BYTES) {
    return NextResponse.json({ error: 'A imagem deve ter no máximo 2 MB.' }, { status: 413 });
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: 'Requisição inválida — envie a imagem como formulário.' },
      { status: 400 },
    );
  }

  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: 'Escolha uma imagem para enviar.' }, { status: 400 });
  }
  if (file.size > PROFESSIONAL_PHOTO_MAX_BYTES) {
    return NextResponse.json({ error: 'A imagem deve ter no máximo 2 MB.' }, { status: 413 });
  }

  let buffer: Uint8Array;
  try {
    buffer = new Uint8Array(await file.arrayBuffer());
  } catch (error) {
    console.error('[agenda] falha ao ler o arquivo da foto:', error);
    return NextResponse.json(
      { error: 'Não foi possível ler a imagem. Tente novamente.' },
      { status: 400 },
    );
  }

  // Tipo REAL por assinatura binária — GIF e disfarces caem aqui.
  const type = detectImageType(buffer);
  if (type === null) {
    return NextResponse.json(
      { error: 'Formato inválido. Envie uma imagem JPG, PNG ou WebP.' },
      { status: 400 },
    );
  }

  try {
    const saved = await saveProfessionalPhoto(tenantId, buffer, type);
    return NextResponse.json({ url: saved.url });
  } catch (error) {
    console.error('[agenda] falha ao gravar a foto do profissional:', error);
    return NextResponse.json(
      { error: 'Não foi possível salvar a imagem. Tente novamente.' },
      { status: 500 },
    );
  }
}
