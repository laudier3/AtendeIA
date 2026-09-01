/**
 * Constantes da sessão SEM imports pesados — o proxy importa daqui para
 * não carregar banco/argon2 no bundle (checagem otimista só lê o cookie).
 */
export const SESSION_COOKIE = 'atendeia_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 dias
