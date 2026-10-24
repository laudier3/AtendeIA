'use client';

import { useState } from 'react';

import { initialsOf } from '@/components/painel/labels';

/**
 * Avatar do profissional com fallback REAL: se a foto não carregar
 * (link externo removido/vencido/bloqueado), degrada para as INICIAIS —
 * nunca um ícone quebrado nem um espaço vazio. O estado de falha é
 * amarrado à URL (trocar a foto reabilita a imagem sem remontar).
 * `className` vale para a imagem E para o fallback — inclua
 * size/rounded/text-* (a <img> ignora text-*; as iniciais usam).
 */
export function ProfessionalAvatar({
  avatarUrl,
  name,
  className,
}: {
  avatarUrl: string | null;
  name: string;
  className: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!avatarUrl || failedUrl === avatarUrl) {
    return (
      <span
        className={`flex shrink-0 items-center justify-center overflow-hidden bg-primary/10 font-semibold text-primary ring-1 ring-primary/20 ${className}`}
        aria-hidden="true"
      >
        {initialsOf(name)}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- host externo arbitrário (link) ou public/ interno (upload); sem otimização necessária
    <img
      src={avatarUrl}
      alt=""
      aria-hidden="true"
      referrerPolicy="no-referrer"
      className={`shrink-0 object-cover ${className}`}
      onError={() => setFailedUrl(avatarUrl)}
    />
  );
}
