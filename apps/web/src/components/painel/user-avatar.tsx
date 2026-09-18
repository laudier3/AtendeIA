import { initialsOf } from './labels';

/**
 * Ícone do usuário (header e sidebar): a foto do perfil quando existe,
 * senão as iniciais do nome — o fallback usa as classes de fonte do
 * contêiner (que desenha o círculo/anel), então aqui só o conteúdo.
 * A imagem é decorativa (o contêiner já carrega aria-label/title).
 */
export function UserAvatar({
  avatarUrl,
  name,
  className,
}: {
  avatarUrl: string | null;
  name: string;
  className?: string;
}) {
  if (!avatarUrl) return <>{initialsOf(name)}</>;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- avatar do usuário em public/, sem otimização necessária
    <img
      src={avatarUrl}
      alt=""
      aria-hidden="true"
      className={`size-full rounded-full object-cover ${className ?? ''}`}
    />
  );
}
