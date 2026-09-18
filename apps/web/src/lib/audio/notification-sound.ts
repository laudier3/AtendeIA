/**
 * Chime de notificação sintetizado via Web Audio API (sem asset).
 *
 * Client-only (usa window/AudioContext); SEM teste unitário direto —
 * Web Audio não existe em node/jsdom. A decisão de TOCAR fica na função
 * pura `shouldPlayNotificationSound` (notification-sound-core).
 */

let audioContext: AudioContext | null = null;

/** Cria (ou retoma) o AudioContext; null fora do navegador. */
function ensureAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioContext) {
    audioContext = new AudioContext();
  }
  if (audioContext.state === 'suspended') {
    audioContext.resume().catch(() => {
      // Autoplay ainda bloqueado (nenhum gesto): fica para a próxima.
    });
  }
  return audioContext;
}

let gestureBound = false;

/**
 * Política de autoplay: o contexto só emite som depois de um gesto do
 * usuário. Anexa listeners once de pointerdown/keydown. Idempotente —
 * seguro no strict mode do React 19 (efeitos rodam 2x em dev).
 */
export function bindNotificationSoundGesture(): void {
  if (gestureBound || typeof window === 'undefined') return;
  gestureBound = true;
  const onFirstGesture = () => ensureAudioContext();
  window.addEventListener('pointerdown', onFirstGesture, { once: true });
  window.addEventListener('keydown', onFirstGesture, { once: true });
}

/**
 * Toca o chime (dois tons curtos e suaves, E5 → A5, envelope curto).
 * Sem contexto rodando (nenhum gesto ainda, navegador sem Web Audio):
 * silenciosamente não faz nada — nunca lança.
 */
export function playNotificationChime(): void {
  const context = ensureAudioContext();
  if (!context || context.state !== 'running') return;

  const now = context.currentTime;
  const notes = [
    { frequency: 659.25, start: now, duration: 0.18 },
    { frequency: 880, start: now + 0.12, duration: 0.24 },
  ];

  for (const { frequency, start, duration } of notes) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.2, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.05);
  }
}
