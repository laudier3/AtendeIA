/**
 * Storage local de avatares — unidade pura em diretório TEMP (nunca
 * public/uploads real). Cobre: detecção REAL por magic bytes (não por
 * extensão), gravação com nome aleatório + flag 'wx', URL derivada do
 * nome salvo, remoção segura (nomes fora do padrão são ignorados) e
 * rejeição de conteúdo não-imagem mesmo com bytes de tamanho válido.
 */

import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  AVATAR_ALLOWED_TYPES,
  AVATAR_MAX_BYTES,
  avatarPublicUrl,
  deleteAvatarFile,
  detectImageType,
  saveAvatar,
} from '@/lib/avatar-storage';

const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00,
]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);
// RIFF mas SEM o chunk WEBP → não é WebP de verdade
const RIFF_NOT_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x41, 0x56, 0x49, 0x20,
]);

let baseDir = '';

beforeAll(async () => {
  baseDir = await mkdtemp(path.join(os.tmpdir(), 'avatar-test-'));
});

afterAll(async () => {
  await rm(baseDir, { recursive: true, force: true });
});

describe('detectImageType (magic bytes — nunca extensão do client)', () => {
  it('reconhece JPEG, PNG e WebP reais', () => {
    expect(detectImageType(JPEG_BYTES)).toBe('image/jpeg');
    expect(detectImageType(PNG_BYTES)).toBe('image/png');
    expect(detectImageType(WEBP_BYTES)).toBe('image/webp');
  });

  it('rejeita texto, binário aleatório e RIFF sem WebP', () => {
    expect(detectImageType(new Uint8Array(Buffer.from('conteúdo que não é imagem')))).toBeNull();
    expect(detectImageType(new Uint8Array([0x00, 0x01, 0x02, 0x03]))).toBeNull();
    expect(detectImageType(RIFF_NOT_WEBP)).toBeNull();
    expect(detectImageType(new Uint8Array(0))).toBeNull();
  });

  it('aceita apenas os três tipos declarados', () => {
    expect(AVATAR_ALLOWED_TYPES).toEqual(['image/jpeg', 'image/png', 'image/webp']);
    expect(AVATAR_MAX_BYTES).toBe(2 * 1024 * 1024);
  });
});

describe('saveAvatar', () => {
  it('grava o arquivo com nome aleatório + extensão do tipo, e devolve a URL pública', async () => {
    const saved = await saveAvatar(PNG_BYTES, 'image/png', baseDir);
    expect(saved.fileName).toMatch(/^[a-f0-9-]{36}\.png$/);
    expect(saved.url).toBe(avatarPublicUrl(saved.fileName));

    const onDisk = await readFile(path.join(baseDir, saved.fileName));
    expect(new Uint8Array(onDisk)).toEqual(PNG_BYTES);
  });

  it('nomes distintos para gravações consecutivas (nunca sobrescreve)', async () => {
    const first = await saveAvatar(JPEG_BYTES, 'image/jpeg', baseDir);
    const second = await saveAvatar(JPEG_BYTES, 'image/jpeg', baseDir);
    expect(first.fileName).not.toBe(second.fileName);
    expect(first.fileName).toMatch(/\.jpg$/);
  });
});

describe('deleteAvatarFile', () => {
  it('remove o arquivo existente e tolera remover de novo (idempotente)', async () => {
    const saved = await saveAvatar(WEBP_BYTES, 'image/webp', baseDir);
    await deleteAvatarFile(saved.fileName, baseDir);
    await expect(stat(path.join(baseDir, saved.fileName))).rejects.toThrow();
    // segunda remoção não lança (arquivo inexistente = objetivo alcançado)
    await expect(deleteAvatarFile(saved.fileName, baseDir)).resolves.toBeUndefined();
  });

  it('IGNORA nomes fora do padrão — nunca caminho arbitrário', async () => {
    const preserved = await saveAvatar(PNG_BYTES, 'image/png', baseDir);
    await expect(deleteAvatarFile('../../etc/passwd', baseDir)).resolves.toBeUndefined();
    await expect(deleteAvatarFile('foto.png', baseDir)).resolves.toBeUndefined();
    await expect(deleteAvatarFile(`${preserved.fileName}.evil`, baseDir)).resolves.toBeUndefined();
    await expect(deleteAvatarFile('', baseDir)).resolves.toBeUndefined();
    // o arquivo válido continua intacto
    await expect(stat(path.join(baseDir, preserved.fileName))).resolves.toMatchObject({ size: 11 });
  });
});
