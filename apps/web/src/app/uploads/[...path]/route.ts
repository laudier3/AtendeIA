// ─── Servir uploads em RUNTIME (nov/2026) ─────────────────────────
// O Next standalone enumera public/ na INICIALIZAÇÃO: arquivos enviados
// DEPOIS do start (fotos de profissionais, avatares) davam 404 até o
// próximo restart — no Docker o volume escondia o problema entre deploys.
// Esta rota serve os uploads DIRETO do disco, em qualquer modo
// (dev/standalone/Docker): mesma pasta dos storages (PROFESSIONAL_PHOTO_
// UPLOAD_DIR/AVATAR_UPLOAD_DIR ou public/uploads), com allowlist estrita
// de caminho (uuid/uuids + extensão conhecida) e resolução dentro da base
// (anti path traversal) — nada além de uploads é servível por aqui.

import { NextResponse, type NextRequest } from 'next/server';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export const dynamic = 'force-dynamic';

const SEGMENT_RE = /^[a-f0-9-]{36}$/;
const FILE_RE = /^[a-f0-9-]{36}\.(jpg|jpeg|png|webp)$/;
const CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/** Base real de uploads: o mesmo critério dos storages do projeto. */
function uploadBaseDir(): string {
  return path.join(process.cwd(), 'public', 'uploads');
}

/** Resolve UM caminho permitido dentro da base — null = fora do contrato. */
function resolveAllowed(segments: string[]): string | null {
  if (segments.length === 2) {
    // uploads/<uuid>.<ext> (avatares antigos ficavam soltos)
    if (FILE_RE.test(segments[1] ?? ''))
      return path.join(uploadBaseDir(), segments[0] ?? '', segments[1] ?? '');
  }
  if (segments.length === 3) {
    // uploads/<kind>/<uuid>/<uuid>.<ext> (avatars e professionals)
    const kind = segments[0];
    if (kind !== 'avatars' && kind !== 'professionals') return null;
    if (!SEGMENT_RE.test(segments[1] ?? '')) return null;
    if (!FILE_RE.test(segments[2] ?? '')) return null;
    return path.join(uploadBaseDir(), kind, segments[1] ?? '', segments[2] ?? '');
  }
  return null;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
): Promise<NextResponse> {
  const { path: segments } = await params;
  const resolved = resolveAllowed(segments ?? []);
  if (!resolved) return new NextResponse('Não encontrado', { status: 404 });

  // Anti path traversal: o caminho final precisa viver DENTRO da base.
  const base = uploadBaseDir();
  const relative = path.relative(base, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return new NextResponse('Não encontrado', { status: 404 });
  }

  try {
    const info = await stat(resolved);
    if (!info.isFile()) return new NextResponse('Não encontrado', { status: 404 });
    const body = await readFile(resolved);
    const extension = resolved.split('.').pop()?.toLowerCase() ?? '';
    return new NextResponse(new Uint8Array(body), {
      headers: {
        'Content-Type': CONTENT_TYPES[extension] ?? 'application/octet-stream',
        'Cache-Control': 'public, max-age=31536000, immutable', // nome = uuid, imutável
      },
    });
  } catch {
    return new NextResponse('Não encontrado', { status: 404 });
  }
}
