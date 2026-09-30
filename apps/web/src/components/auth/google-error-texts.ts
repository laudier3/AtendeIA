/**
 * Textos FIXOS por motivo dos redirects de falha do login/cadastro com
 * Google (?google=<motivo>) — fonte única para /entrar e /registrar.
 * Nunca ecoar erro do provider.
 */
export const GOOGLE_ERRO_TEXTS: Record<
  string,
  { tone: 'success' | 'destructive' | 'info'; text: string }
> = {
  negado: { tone: 'info', text: 'Autorização com o Google cancelada. Nada foi alterado.' },
  estado: { tone: 'destructive', text: 'Não foi possível validar a solicitação. Tente novamente.' },
  codigo: {
    tone: 'destructive',
    text: 'A autorização com o Google expirou. Tente novamente com o Google.',
  },
  rede: {
    tone: 'destructive',
    text: 'Não foi possível falar com o Google agora. Tente em instantes.',
  },
  config: {
    tone: 'destructive',
    text: 'O login com Google não está configurado neste servidor. Entre com e-mail e senha.',
  },
  interno: {
    tone: 'destructive',
    text: 'Algo deu errado com o Google. Tente novamente em instantes.',
  },
  'email-nao-verificado': {
    tone: 'destructive',
    text: 'Sua conta Google não tem um e-mail confirmado. Entre com e-mail e senha.',
  },
  'email-pendente': {
    tone: 'destructive',
    text: 'Já existe uma conta com este e-mail, mas ela ainda não foi confirmada. Entre com e-mail e senha (ou reenvie o link de confirmação) e depois vincule o Google pelo perfil.',
  },
  limite: {
    tone: 'destructive',
    text: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.',
  },
  bloqueado: {
    tone: 'destructive',
    text: 'Esta conta foi bloqueada. Entre em contato com o suporte.',
  },
};
