'use client';

/* eslint-disable @next/next/no-img-element -- URLs arbitrárias do usuário
(link externo ou public/ interno): next/image não otimiza host desconhecido
sem allowlist, e a prévia precisa do onLoad/onError para a prova real. */

import { useEffect, useRef, useState } from 'react';
import { Link2, Loader2, Trash2, Upload } from 'lucide-react';

import { Button } from '@smartatende/ui';
import {
  detectImageType,
  PHOTO_ALLOWED_TYPES,
  PROFESSIONAL_PHOTO_MAX_BYTES,
} from '@/lib/agenda/image-signature';
import { looksLikePageUrl, PHOTO_LINK_HINT, validatePhotoUrl } from '@/lib/agenda/photo-url';

const INPUT_CLASS =
  'h-10 rounded-lg border border-border bg-input/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-ring focus:ring-3 focus:ring-ring/30';

type PhotoValue = { type: 'url' | 'upload'; url: string };

/**
 * Seção "Foto do profissional" do cadastro/edição: duas opções — LINK
 * (URL externa validada e provada pelo navegador: a prévia <img> precisa
 * REALMENTE carregar) ou UPLOAD (arquivo validado por tamanho/type/magic
 * bytes no client E no backend, com progresso do envio). O que vale no
 * formulário são os hidden inputs `avatarUrl`/`avatarType` — a action
 * revalida o par no servidor (nunca confia no client).
 *
 * Foto atual salva nunca é perdida por trocar de aba ou link quebrado:
 * substituir/remover são intenções explícitas. `onValidityChange` trava o
 * botão de salvar enquanto há uma foto NOVA pendente (link não carregado
 * ou arquivo escolhido sem enviar).
 */
export function ProfessionalPhotoField({
  savedPhoto,
  onValidityChange,
}: {
  /** Foto já salva no banco (edição). Null = cadastro sem foto. */
  savedPhoto?: PhotoValue | null;
  onValidityChange?: (valid: boolean) => void;
}) {
  const [mode, setMode] = useState<'url' | 'upload'>(savedPhoto?.type ?? 'url');
  const [committed, setCommitted] = useState<PhotoValue | null>(savedPhoto ?? null);

  // Aba LINK: o input, o estado da prévia e o erro de formato.
  const [urlInput, setUrlInput] = useState(savedPhoto?.type === 'url' ? savedPhoto.url : '');
  const [linkState, setLinkState] = useState<'checking' | 'loaded' | 'failed' | null>(
    savedPhoto?.type === 'url' ? 'checking' : null,
  );
  const [formatError, setFormatError] = useState<string | null>(null);

  // Aba UPLOAD: arquivo escolhido (ainda não enviado) e o envio.
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const urlResult = urlInput.trim() !== '' ? validatePhotoUrl(urlInput) : null;
  const normalizedUrl =
    urlResult !== null && urlResult.ok && formatError === null ? urlResult.url : null;

  // O botão de salvar do form só libera com o widget resolvido: nada de
  // foto nova pendente (link em carga/falha ou arquivo sem enviar).
  const valid =
    !uploading &&
    (mode === 'url'
      ? urlInput.trim() === '' ||
        (savedPhoto?.type === 'url' && urlInput.trim() === savedPhoto.url) ||
        (formatError === null && linkState === 'loaded')
      : pendingFile === null);
  const validityRef = useRef(onValidityChange);
  validityRef.current = onValidityChange;
  useEffect(() => {
    validityRef.current?.(valid);
  }, [valid]);

  // Revoga a URL local da prévia ao trocar/descartar o arquivo.
  useEffect(() => {
    return () => {
      if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
    };
  }, [pendingPreviewUrl]);

  const switchMode = (next: 'url' | 'upload') => {
    if (next === mode) return;
    setMode(next);
    // Intenção de substituir por OUTRO método: zera os estados
    // transitórios (a foto comprometida continua até ser substituída).
    setUrlInput('');
    setLinkState(null);
    setFormatError(null);
    if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
    setPendingFile(null);
    setPendingPreviewUrl(null);
    setUploadError(null);
    setUploading(false);
    setUploadProgress(0);
  };

  const removePhoto = () => {
    setCommitted(null);
    setUrlInput('');
    setLinkState(null);
    setFormatError(null);
    if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
    setPendingFile(null);
    setPendingPreviewUrl(null);
    setUploadError(null);
  };

  const handleUrlChange = (value: string) => {
    setUrlInput(value);
    const trimmed = value.trim();
    if (trimmed === '') {
      setFormatError(null);
      setLinkState(null);
      return;
    }
    // Link já salvo inalterado: mantém a foto e não exige novo load.
    if (savedPhoto?.type === 'url' && trimmed === savedPhoto.url) {
      setFormatError(null);
      setLinkState('loaded');
      return;
    }
    const result = validatePhotoUrl(trimmed);
    if (!result.ok) {
      setFormatError(result.error);
      setLinkState('failed');
      return;
    }
    setFormatError(null);
    setLinkState('checking');
  };

  const handleFileSelected = async (file: File | null) => {
    setUploadError(null);
    setUploadProgress(0);
    if (!file) return;
    if (file.size > PROFESSIONAL_PHOTO_MAX_BYTES) {
      setUploadError('A imagem deve ter no máximo 2 MB.');
      return;
    }
    if (file.type !== '' && !PHOTO_ALLOWED_TYPES.includes(file.type as never)) {
      setUploadError(
        file.type === 'image/gif'
          ? 'GIF não é suportado. Envie uma imagem JPG, PNG ou WebP.'
          : 'Formato não suportado. Envie uma imagem JPG, PNG ou WebP.',
      );
      return;
    }
    // Tipo REAL por assinatura binária já no client (o backend revalida).
    try {
      const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
      if (detectImageType(head) === null) {
        setUploadError('O arquivo não é uma imagem válida (JPG, PNG ou WebP).');
        return;
      }
    } catch {
      setUploadError('Não foi possível ler o arquivo. Tente novamente.');
      return;
    }
    if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
    setPendingFile(file);
    setPendingPreviewUrl(URL.createObjectURL(file));
  };

  const uploadFile = () => {
    if (!pendingFile || uploading) return;
    setUploading(true);
    setUploadProgress(0);
    setUploadError(null);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/painel/agenda/professionals/photo');
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        setUploadProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      setUploading(false);
      let payload: { url?: string; error?: string } = {};
      try {
        payload = JSON.parse(xhr.responseText) as { url?: string; error?: string };
      } catch {
        payload = {};
      }
      if (xhr.status >= 200 && xhr.status < 300 && payload.url) {
        setCommitted({ type: 'upload', url: payload.url });
        if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
        setPendingFile(null);
        setPendingPreviewUrl(null);
        setUploadProgress(100);
      } else {
        setUploadError(payload.error ?? 'Não foi possível enviar a imagem. Tente novamente.');
      }
    };
    xhr.onerror = () => {
      setUploading(false);
      setUploadError('Não foi possível enviar a imagem. Verifique a conexão e tente novamente.');
    };
    const formData = new FormData();
    formData.append('file', pendingFile);
    xhr.send(formData);
  };

  const linkFailureMessage = looksLikePageUrl(urlInput.trim())
    ? `Esse endereço parece ser uma página, não uma imagem. ${PHOTO_LINK_HINT}`
    : `Não foi possível carregar a imagem nesse endereço. ${PHOTO_LINK_HINT}`;

  return (
    <div className="rounded-xl border border-border/60 bg-background/40 p-4">
      <p className="text-xs font-medium text-muted-foreground">Foto do profissional</p>

      {/* Foto comprometida (a que vai no banco no save). */}
      {committed ? (
        <div className="mt-2 flex items-center gap-3">
          <img
            src={committed.url}
            alt="Foto atual"
            className="size-14 shrink-0 rounded-xl object-cover ring-1 ring-border"
          />
          <div className="min-w-0 flex-1">
            <p className="text-sm text-foreground">
              {committed.type === 'upload' ? 'Imagem enviada' : 'Link definido'}
            </p>
            <p className="truncate text-xs text-muted-foreground" title={committed.url}>
              {committed.url}
            </p>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={removePhoto}>
            <Trash2
              className="size-3.5 text-destructive"
              data-icon="inline-start"
              aria-hidden="true"
            />
            Remover foto
          </Button>
        </div>
      ) : null}

      {/* Seletor do método (abas). */}
      <div className="mt-3 inline-flex rounded-lg border border-border p-0.5" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'url'}
          className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
            mode === 'url'
              ? 'bg-primary/10 text-primary'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => switchMode('url')}
        >
          <Link2 className="size-3.5" aria-hidden="true" />
          Usar link da imagem
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'upload'}
          className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
            mode === 'upload'
              ? 'bg-primary/10 text-primary'
              : 'text-muted-foreground hover:text-foreground'
          }`}
          onClick={() => switchMode('upload')}
        >
          <Upload className="size-3.5" aria-hidden="true" />
          Enviar imagem do dispositivo
        </button>
      </div>

      {/* Aba LINK: validação de formato + prova real no navegador. */}
      {mode === 'url' ? (
        <div className="mt-3 space-y-2">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              Link da imagem (https)
            </span>
            <input
              type="text"
              inputMode="url"
              value={urlInput}
              onChange={(event) => handleUrlChange(event.target.value)}
              placeholder="https://exemplo.com/foto.jpg"
              maxLength={500}
              className={`${INPUT_CLASS} w-full`}
            />
          </label>

          {normalizedUrl ? (
            <div className="flex items-start gap-3 rounded-lg border border-border/60 p-2">
              <div className="relative size-14 shrink-0 overflow-hidden rounded-xl ring-1 ring-border">
                <img
                  key={normalizedUrl}
                  src={normalizedUrl}
                  alt="Prévia da foto"
                  className="size-full object-cover"
                  onLoad={() => {
                    setLinkState('loaded');
                    setCommitted({ type: 'url', url: normalizedUrl });
                  }}
                  onError={() => setLinkState('failed')}
                />
                {linkState === 'checking' ? (
                  <span className="absolute inset-0 flex items-center justify-center bg-black/40">
                    <Loader2
                      className="size-5 animate-spin text-white"
                      aria-label="Validando imagem…"
                    />
                  </span>
                ) : null}
              </div>
              <div className="min-w-0 text-xs">
                {linkState === 'loaded' ? (
                  <p className="text-foreground">
                    Prévia carregada — a foto será salva com o cadastro.
                  </p>
                ) : linkState === 'failed' ? (
                  <p className="text-destructive">{linkFailureMessage}</p>
                ) : null}
              </div>
            </div>
          ) : formatError ? (
            <p className="text-xs text-destructive">{formatError}</p>
          ) : null}

          <p className="text-xs text-muted-foreground">
            Links http só funcionam para testes locais — em produção use https.
          </p>
        </div>
      ) : null}

      {/* Aba UPLOAD: escolha → prévia → envio com progresso. */}
      {mode === 'upload' ? (
        <div className="mt-3 space-y-2">
          <input
            ref={fileInputRef}
            type="file"
            name="photo"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            onChange={(event) => {
              void handleFileSelected(event.target.files?.[0] ?? null);
              event.target.value = ''; // permite reenviar o mesmo arquivo
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="size-3.5" data-icon="inline-start" aria-hidden="true" />
              {committed?.type === 'upload' ? 'Substituir imagem' : 'Escolher imagem'}
            </Button>
            {pendingFile ? (
              <Button type="button" size="sm" disabled={uploading} onClick={uploadFile}>
                {uploading ? (
                  <>
                    <Loader2
                      className="size-3.5 animate-spin"
                      data-icon="inline-start"
                      aria-hidden="true"
                    />
                    Enviando… {uploadProgress}%
                  </>
                ) : (
                  'Enviar imagem'
                )}
              </Button>
            ) : null}
          </div>

          {pendingPreviewUrl && pendingFile ? (
            <div className="flex items-start gap-3 rounded-lg border border-border/60 p-2">
              <img
                src={pendingPreviewUrl}
                alt="Imagem selecionada"
                className="size-14 shrink-0 rounded-xl object-cover ring-1 ring-border"
              />
              <div className="min-w-0 flex-1 text-xs">
                <p className="truncate text-foreground">{pendingFile.name}</p>
                <p className="text-muted-foreground">
                  {Math.max(1, Math.round(pendingFile.size / 1024))} KB · JPG, PNG ou WebP até 2 MB
                </p>
                {uploading ? (
                  <div
                    role="progressbar"
                    aria-valuenow={uploadProgress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted"
                  >
                    <div
                      className="h-full rounded-full bg-primary transition-[width]"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                ) : (
                  <p className="mt-1 text-muted-foreground">
                    Confira a prévia e clique em Enviar imagem para salvar.
                  </p>
                )}
              </div>
            </div>
          ) : null}

          {uploadError ? <p className="text-xs text-destructive">{uploadError}</p> : null}
          <p className="text-xs text-muted-foreground">
            Envie JPG, PNG ou WebP com até 2 MB. A imagem fica salva no sistema e continua
            disponível depois de fechar a página.
          </p>
        </div>
      ) : null}

      {/* O par (url, tipo) é o que a action valida e grava. */}
      <input type="hidden" name="avatarUrl" value={committed?.url ?? ''} />
      <input type="hidden" name="avatarType" value={committed?.type ?? ''} />
    </div>
  );
}
