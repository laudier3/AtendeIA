// ─── Storage de fotos de profissionais (public/uploads/professionals) ─
// Mesma linha do avatar-storage (que serve os avatares de usuário): o
// projeto não tem S3/Cloudinary — arquivos em disco servidos de public/
// (Next), nome aleatório (UUID + extensão derivada dos MAGIC BYTES —
// nunca do input do client), validação REAL de tipo por assinatura
// binária (detectImageType compartilhado) e limite de 2MB no backend.
// Isolamento entre empresas: subdiretório POR TENANT
// (/uploads/professionals/{tenantId}/…) + nome de arquivo imprevisível.
// Em produção o diretório public/uploads é um VOLUME do compose
// (uploads_data) — as fotos sobrevivem a rebuilds do container.
// `PROFESSIONAL_PHOTO_UPLOAD_DIR` redireciona o diretório (testes usam tmp).

import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  detectImageType,
  PROFESSIONAL_PHOTO_MAX_BYTES,
  type PhotoImageType,
} from './image-signature';
import { validatePhotoUrl } from './photo-url';

export { PROFESSIONAL_PHOTO_MAX_BYTES, detectImageType };

const TENANT_ID_RE = /^[a-f0-9-]{36}$/i;
const UPLOAD_FILE_RE = /^[a-f0-9-]{36}\.(jpg|png|webp)$/;

/** Diretório das fotos do tenant (env de teste sobrepõe — absoluto entra
 * como está; sem env, relativo ao cwd do servidor, que é a raiz do app). */
export function professionalPhotoBaseDir(tenantId: string): string {
  const base = process.env.PROFESSIONAL_PHOTO_UPLOAD_DIR;
  return path.join(base ?? path.join(process.cwd(), 'public/uploads/professionals'), tenantId);
}

/** URL pública relativa da foto (o caminho nasce do fileName gerado). */
export function professionalPhotoPublicUrl(tenantId: string, fileName: string): string {
  return `/uploads/professionals/${tenantId}/${fileName}`;
}

/** tenantId entra num CAMINHO de diretório — precisa ser UUID de sessão
 * válido (defesa em profundidade; a sessão já garante a origem). */
function assertTenantId(tenantId: string): void {
  if (!TENANT_ID_RE.test(tenantId)) {
    throw new Error('tenantId inválido para storage de fotos');
  }
}

/** Grava a foto com nome aleatório (flag 'wx': nunca sobrescreve). */
export async function saveProfessionalPhoto(
  tenantId: string,
  buffer: Uint8Array,
  type: PhotoImageType,
): Promise<{ fileName: string; url: string }> {
  assertTenantId(tenantId);
  const baseDir = professionalPhotoBaseDir(tenantId);
  await mkdir(baseDir, { recursive: true });
  const fileName = `${randomUUID()}.${photoExtensionOf(type)}`;
  await writeFile(path.join(baseDir, fileName), buffer, { flag: 'wx' });
  return { fileName, url: professionalPhotoPublicUrl(tenantId, fileName) };
}

/**
 * Extrai o fileName de uma URL interna de foto DO TENANT. O formato é
 * validado (UUID + extensão conhecida) para nunca aceitar caminho
 * arbitrário vindo de dados corrompidos; URL de outro tenant retorna
 * null (isolamento entre empresas também na remoção).
 */
export function professionalPhotoFileName(url: string, tenantId: string): string | null {
  const prefix = `/uploads/professionals/${tenantId}/`;
  if (!url.startsWith(prefix)) return null;
  const fileName = url.slice(prefix.length);
  return UPLOAD_FILE_RE.test(fileName) ? fileName : null;
}

/**
 * Remove o arquivo da foto pelo nome SALVO no banco. Falha ao remover
 * não derruba o fluxo (arquivo órfão é aceitável; a URL do banco já foi
 * limpa).
 */
export async function deleteProfessionalPhoto(tenantId: string, url: string): Promise<void> {
  const fileName = professionalPhotoFileName(url, tenantId);
  if (!fileName) return;
  try {
    await unlink(path.join(professionalPhotoBaseDir(tenantId), fileName));
  } catch {
    // Arquivo inexistente = objetivo alcançado.
  }
}

/** Extensão derivada do tipo detectado (mesmo mapa do avatar-storage). */
export function photoExtensionOf(type: PhotoImageType): 'jpg' | 'png' | 'webp' {
  return type === 'image/jpeg' ? 'jpg' : type === 'image/png' ? 'png' : 'webp';
}

/**
 * Pareamento (avatarUrl, avatarType) que chega do formulário — chamado
 * pelas server actions ANTES de gravar. Devolve a mensagem de erro ou
 * null quando válido. Regras:
 *   - upload: a URL precisa ser uma foto interna DO TENANT (o client
 *     nunca envia caminho de outro tenant);
 *   - link: a URL passa pela validação https estrita;
 *   - sem foto: ambos vazios.
 */
export function validateProfessionalPhotoPair(
  avatarUrl: string | null | undefined,
  avatarType: string | null | undefined,
  tenantId: string,
): string | null {
  const url = (avatarUrl ?? '').trim();
  const type = avatarType === 'url' || avatarType === 'upload' ? avatarType : null;

  if (url === '') return null; // sem foto (ou removida) — ok em qualquer tipo
  if (type === 'upload') {
    return professionalPhotoFileName(url, tenantId) !== null
      ? null
      : 'Foto enviada inválida. Envie a imagem novamente.';
  }
  const result = validatePhotoUrl(url);
  return result.ok ? null : result.error;
}
