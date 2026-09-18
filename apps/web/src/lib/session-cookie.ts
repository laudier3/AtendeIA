/**
 * Constantes da sessão SEM imports pesados — o proxy importa daqui para
 * não carregar banco/argon2 no bundle (checagem otimista só lê o cookie).
 */
export const SESSION_COOKIE = 'smartatende_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 dias

/** Dismiss do modal de planos: httpOnly, vive o tempo da sessão e é
 *  apagado no logout → o modal reaparece a cada novo login. */
export const PLAN_MODAL_COOKIE = 'smartatende_plan_modal_dismissed';
