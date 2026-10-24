/**
 * Storage de fotos de profissionais — unidade pura em diretório TEMP
 * (nunca public/uploads real, via PROFESSIONAL_PHOTO_UPLOAD_DIR). Cobre:
 * gravação com nome aleatório + flag 'wx', extensão derivada dos MAGIC
 * BYTES, extração segura do fileName (só padrão UUID+ext; URL de OUTRO
 * tenant não extrai — isolamento entre empresas) e o pareamento
 * (avatarUrl, avatarType) validado pelas server actions.
 */

import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  deleteProfessionalPhoto,
  photoExtensionOf,
  professionalPhotoFileName,
  professionalPhotoPublicUrl,
  saveProfessionalPhoto,
  validateProfessionalPhotoPair,
} from '@/lib/agenda/professional-photos';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00,
]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

let baseDir = '';

beforeAll(async () => {
  baseDir = await mkdtemp(path.join(os.tmpdir(), 'professional-photo-test-'));
  process.env.PROFESSIONAL_PHOTO_UPLOAD_DIR = baseDir;
});

afterAll(async () => {
  delete process.env.PROFESSIONAL_PHOTO_UPLOAD_DIR;
  await rm(baseDir, { recursive: true, force: true });
});

describe('saveProfessionalPhoto', () => {
  it('grava com nome UUID + extensão do tipo e devolve URL pública do tenant', async () => {
    const { fileName, url } = await saveProfessionalPhoto(TENANT_A, PNG_BYTES, 'image/png');
    expect(fileName).toMatch(/^[a-f0-9-]{36}\.png$/);
    expect(url).toBe(professionalPhotoPublicUrl(TENANT_A, fileName));
    const saved = await readFile(path.join(baseDir, TENANT_A, fileName));
    expect(new Uint8Array(saved)).toEqual(PNG_BYTES);
  });

  it('deriva a extensão do tipo detectado (nunca do input do client)', () => {
    expect(photoExtensionOf('image/jpeg')).toBe('jpg');
    expect(photoExtensionOf('image/png')).toBe('png');
    expect(photoExtensionOf('image/webp')).toBe('webp');
  });

  it('rejeita tenantId que não é UUID (defesa em profundidade)', async () => {
    await expect(saveProfessionalPhoto('../../etc', PNG_BYTES, 'image/png')).rejects.toThrow();
  });
});

describe('professionalPhotoFileName', () => {
  it('extrai o fileName de URL do próprio tenant', () => {
    const url = professionalPhotoPublicUrl(TENANT_A, '33333333-3333-4333-8333-333333333333.jpg');
    expect(professionalPhotoFileName(url, TENANT_A)).toBe(
      '33333333-3333-4333-8333-333333333333.jpg',
    );
  });

  it('não extrai URL de outro tenant (isolamento também na remoção)', () => {
    const url = professionalPhotoPublicUrl(TENANT_B, '33333333-3333-4333-8333-333333333333.jpg');
    expect(professionalPhotoFileName(url, TENANT_A)).toBeNull();
  });

  it('não extrai nome fora do padrão (path traversal, sem ext, qualquer sufixo)', () => {
    expect(professionalPhotoFileName(`${TENANT_A}/../../etc/passwd`, TENANT_A)).toBeNull();
    expect(professionalPhotoFileName(`${TENANT_A}/foto.jpg.evil`, TENANT_A)).toBeNull();
    expect(professionalPhotoFileName(`${TENANT_A}/foto.txt`, TENANT_A)).toBeNull();
    expect(professionalPhotoFileName(`/uploads/professionals/${TENANT_A}/x`, TENANT_A)).toBeNull();
  });
});

describe('deleteProfessionalPhoto', () => {
  it('remove o arquivo gravado e ignora remoção repetida', async () => {
    const { url } = await saveProfessionalPhoto(TENANT_A, JPEG_BYTES, 'image/jpeg');
    await expect(
      stat(path.join(baseDir, TENANT_A, professionalPhotoFileName(url, TENANT_A)!)),
    ).resolves.toBeTruthy();
    await deleteProfessionalPhoto(TENANT_A, url);
    await expect(
      stat(path.join(baseDir, TENANT_A, professionalPhotoFileName(url, TENANT_A)!)),
    ).rejects.toThrow();
    await expect(deleteProfessionalPhoto(TENANT_A, url)).resolves.toBeUndefined();
  });

  it('não remove URL de outro tenant nem nome inválido', async () => {
    const { url } = await saveProfessionalPhoto(TENANT_B, WEBP_BYTES, 'image/webp');
    await deleteProfessionalPhoto(TENANT_A, url); // tenant errado → intocado
    const fileName = professionalPhotoFileName(url, TENANT_B)!;
    await expect(stat(path.join(baseDir, TENANT_B, fileName))).resolves.toBeTruthy();
  });
});

describe('validateProfessionalPhotoPair', () => {
  it('aceita sem foto (URL vazia) em qualquer tipo', () => {
    expect(validateProfessionalPhotoPair('', '', TENANT_A)).toBeNull();
    expect(validateProfessionalPhotoPair('', 'upload', TENANT_A)).toBeNull();
    expect(validateProfessionalPhotoPair('', 'url', TENANT_A)).toBeNull();
  });

  it('aceita upload apontando para foto interna do próprio tenant', async () => {
    const { url } = await saveProfessionalPhoto(TENANT_A, PNG_BYTES, 'image/png');
    expect(validateProfessionalPhotoPair(url, 'upload', TENANT_A)).toBeNull();
  });

  it('rejeita upload apontando para URL externa ou de outro tenant', async () => {
    const external = 'https://exemplo.com/foto.png';
    expect(validateProfessionalPhotoPair(external, 'upload', TENANT_A)).toMatch(/enviada/i);
    const otherTenant = professionalPhotoPublicUrl(
      TENANT_B,
      '33333333-3333-4333-8333-333333333333.png',
    );
    expect(validateProfessionalPhotoPair(otherTenant, 'upload', TENANT_A)).toMatch(/enviada/i);
  });

  it('valida o link com as regras de URL (https, sem javascript:)', () => {
    expect(
      validateProfessionalPhotoPair('https://exemplo.com/foto.png', 'url', TENANT_A),
    ).toBeNull();
    expect(validateProfessionalPhotoPair('javascript:alert(1)', 'url', TENANT_A)).not.toBeNull();
    expect(
      validateProfessionalPhotoPair('http://externo.com/foto.png', 'url', TENANT_A),
    ).not.toBeNull();
  });
});
