// ─── Storage local de avatares (public/uploads/avatars) ───────────
// O projeto não tem S3/Cloudinary/Blob — este é o storage mínimo e
// honesto: arquivos em disco servidos de public/ (Next), nome aleatório
// (UUID + extensão derivada dos MAGIC BYTES — nunca do input do client),
// validação REAL de tipo por assinatura binária e limite de 2MB imposto
// no backend. Nada de blob no banco.
// `AVATAR_UPLOAD_DIR` redireciona o diretório (testes usam tmp).

import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const AVATAR_MAX_BYTES = 2 * 1024 * 1024; // 2MB

export const AVATAR_ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type AvatarImageType = (typeof AVATAR_ALLOWED_TYPES)[number];

const EXTENSIONS: Record<AvatarImageType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * Detecção por magic bytes (JPEG FFD8FF, PNG 89504E47…, WebP RIFF…WEBP).
 * A extensão/type declarados pelo client são irrelevantes — confiamos
 * só no conteúdo.
 */
export function detectImageType(buffer: Uint8Array): AvatarImageType | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/** Diretório base dos avatares (env de teste sobrepõe). */
export function avatarBaseDir(): string {
  return process.env.AVATAR_UPLOAD_DIR ?? path.join(process.cwd(), 'public', 'uploads', 'avatars');
}

/** URL pública relativa do avatar (o caminho nasce do fileName gerado). */
export function avatarPublicUrl(fileName: string): string {
  return `/uploads/avatars/${fileName}`;
}

/** Grava o avatar com nome aleatório (flag 'wx': nunca sobrescreve). */
export async function saveAvatar(
  buffer: Uint8Array,
  type: AvatarImageType,
  baseDir = avatarBaseDir(),
): Promise<{ fileName: string; url: string }> {
  await mkdir(baseDir, { recursive: true });
  const fileName = `${randomUUID()}.${EXTENSIONS[type]}`;
  await writeFile(path.join(baseDir, fileName), buffer, { flag: 'wx' });
  return { fileName, url: avatarPublicUrl(fileName) };
}

/**
 * Remove o arquivo do avatar pelo nome SALVO no banco — o formato é
 * validado (UUID + extensão conhecida) para nunca aceitar caminho
 * arbitrário vindo de dados corrompidos. Falha ao remover não derruba
 * o fluxo (arquivo órfão é aceitável; a URL do banco já foi limpa).
 */
export async function deleteAvatarFile(fileName: string, baseDir = avatarBaseDir()): Promise<void> {
  if (!/^[a-f0-9-]{36}\.(jpg|png|webp)$/.test(fileName)) return;
  try {
    await unlink(path.join(baseDir, fileName));
  } catch {
    // Arquivo inexistente = objetivo alcançado.
  }
}
