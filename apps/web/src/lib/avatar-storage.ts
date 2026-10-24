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

// Detector de magic bytes compartilhado (fonte única em lib/agenda —
// re-exportado aqui para não quebrar os consumidores existentes).
import { detectImageType } from './agenda/image-signature';
import type { PhotoImageType } from './agenda/image-signature';

export { detectImageType };
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024; // 2MB

export const AVATAR_ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type AvatarImageType = PhotoImageType;

const EXTENSIONS: Record<AvatarImageType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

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
