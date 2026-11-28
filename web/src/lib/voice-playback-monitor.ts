import type { VoiceAlertResponse } from "@/lib/server/voice-alert";

export interface VoicePlaybackSnapshot {
  readonly visible: boolean;
  readonly playing: boolean;
  readonly hudOpen: boolean;
  readonly payload: VoiceAlertResponse | null;
  readonly startedAt: number;
}

export interface VoicePlaybackTelemetry {
  readonly playing: boolean;
  readonly rms: number;
  readonly spectrum: Float32Array;
  readonly waveform: Float32Array;
}

const SPECTRUM_BINS = 64;
const WAVEFORM_SAMPLES = 64;

let snapshot: VoicePlaybackSnapshot = {
  visible: false,
  playing: false,
  hudOpen: false,
  payload: null,
  startedAt: 0,
};

const listeners = new Set<() => void>();
const killSwitchListeners = new Set<() => void>();
let pendingKillSwitchRequest = false;
let activeAudio: HTMLAudioElement | null = null;
let sharedAudioCtx: AudioContext | null = null;
let activeAnalyser: AnalyserNode | null = null;
let freqBuf: Uint8Array<ArrayBuffer> | null = null;
let timeBuf: Uint8Array<ArrayBuffer> | null = null;
let smoothedRms = 0;
let autoHideTimer: ReturnType<typeof setTimeout> | null = null;
let speechPollTimer: ReturnType<typeof setInterval> | null = null;
let toastHovered = false;

const spectrumOut = new Float32Array(SPECTRUM_BINS);
const waveformOut = new Float32Array(WAVEFORM_SAMPLES);

function emitSnapshot(next: VoicePlaybackSnapshot) {
  snapshot = next;
  for (const listener of listeners) {
    listener();
  }
}

export function setVoiceHudOpenState(open: boolean): void {
  if (snapshot.hudOpen === open) {
    return;
  }
  emitSnapshot({
    ...snapshot,
    hudOpen: open,
  });
}

export function requestGlobalVoiceKillSwitch(): void {
  pendingKillSwitchRequest = true;
  for (const listener of killSwitchListeners) {
    listener();
  }
}

export function consumeGlobalVoiceKillSwitchRequest(): boolean {
  if (!pendingKillSwitchRequest) {
    return false;
  }
  pendingKillSwitchRequest = false;
  return true;
}

export function subscribeGlobalVoiceKillSwitch(
  listener: () => void,
): () => void {
  killSwitchListeners.add(listener);
  return () => {
    killSwitchListeners.delete(listener);
  };
}

function clearTimers() {
  if (autoHideTimer !== null) {
    clearTimeout(autoHideTimer);
    autoHideTimer = null;
  }
  if (speechPollTimer !== null) {
    clearInterval(speechPollTimer);
    speechPollTimer = null;
  }
}

function scheduleAutoDismiss(delayMs = 5600) {
  if (autoHideTimer !== null) {
    clearTimeout(autoHideTimer);
  }
  autoHideTimer = setTimeout(() => {
    if (toastHovered || snapshot.playing) {
      return;
    }
    emitSnapshot({
      ...snapshot,
      visible: false,
      playing: false,
    });
  }, delayMs);
}

export function setVoiceToastHovered(hovered: boolean): void {
  toastHovered = hovered;
  if (!hovered && snapshot.visible && !snapshot.playing) {
    scheduleAutoDismiss(3600);
  }
}

export function subscribeVoicePlayback(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getVoicePlaybackSnapshot(): VoicePlaybackSnapshot {
  return snapshot;
}

export function stopVoicePlayback(): void {
  clearTimers();
  activeAnalyser = null;
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.src = "";
    } catch {
      // Ignore
    }
    activeAudio = null;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore
    }
  }
  if (snapshot.playing) {
    emitSnapshot({
      ...snapshot,
      playing: false,
    });
  }
}

export function dismissVoiceNotification(): void {
  stopVoicePlayback();
  if (snapshot.visible) {
    emitSnapshot({
      ...snapshot,
      visible: false,
      playing: false,
    });
  }
}

export function readVoicePlaybackTelemetry(): VoicePlaybackTelemetry {
  if (!snapshot.playing) {
    smoothedRms *= 0.82;
    spectrumOut.fill(0);
    waveformOut.fill(0);
    return {
      playing: false,
      rms: smoothedRms,
      spectrum: spectrumOut,
      waveform: waveformOut,
    };
  }

  if (activeAnalyser && freqBuf && timeBuf) {
    activeAnalyser.getByteFrequencyData(freqBuf);
    activeAnalyser.getByteTimeDomainData(timeBuf);

    let sumSq = 0;
    for (let i = 0; i < timeBuf.length; i++) {
      const v = ((timeBuf[i] ?? 128) - 128) / 128;
      sumSq += v * v;
    }
    const rawRms = Math.sqrt(sumSq / timeBuf.length);
    smoothedRms = smoothedRms * 0.65 + Math.min(1, rawRms * 3.8) * 0.35;

    for (let i = 0; i < SPECTRUM_BINS; i++) {
      const idx = Math.min(
        freqBuf.length - 1,
        1 + Math.floor((i / SPECTRUM_BINS) * 72),
      );
      spectrumOut[i] = (freqBuf[idx] ?? 0) / 255;
    }

    const step = Math.max(1, Math.floor(timeBuf.length / WAVEFORM_SAMPLES));
    for (let i = 0; i < WAVEFORM_SAMPLES; i++) {
      const raw = timeBuf[Math.min(timeBuf.length - 1, i * step)] ?? 128;
      waveformOut[i] = (raw - 128) / 128;
    }

    return {
      playing: true,
      rms: smoothedRms,
      spectrum: spectrumOut,
      waveform: waveformOut,
    };
  }

  // Smooth syllable-cadence envelope fallback (for SpeechSynthesis or muted WebAudio)
  const now =
    typeof performance !== "undefined" ? performance.now() / 1000 : Date.now() / 1000;
  const syllableGate =
    0.45 +
    0.35 * Math.sin(now * 8.4) +
    0.2 * Math.sin(now * 13.7 + 0.8);
  smoothedRms = Math.max(0.08, Math.min(0.85, syllableGate * 0.62));
  for (let i = 0; i < SPECTRUM_BINS; i++) {
    spectrumOut[i] = Math.max(
      0.06,
      smoothedRms * (0.45 + 0.55 * Math.abs(Math.sin(now * 7.2 + i * 0.27))),
    );
  }
  for (let i = 0; i < WAVEFORM_SAMPLES; i++) {
    waveformOut[i] =
      smoothedRms * 0.65 * Math.sin(now * 16 + i * 0.42);
  }
  return {
    playing: true,
    rms: smoothedRms,
    spectrum: spectrumOut,
    waveform: waveformOut,
  };
}

export function playMonitoredVoiceAlert(
  payload: VoiceAlertResponse,
  overrideLocale?: "en" | "es" | "pt",
): void {
  if (typeof window === "undefined") {
    return;
  }

  stopVoicePlayback();
  const startedAt = Date.now();

  emitSnapshot({
    visible: true,
    playing: true,
    hudOpen: snapshot.hudOpen,
    payload,
    startedAt,
  });

  const markFinished = () => {
    activeAnalyser = null;
    if (snapshot.startedAt !== startedAt) {
      return;
    }
    emitSnapshot({
      ...snapshot,
      playing: false,
    });
    scheduleAutoDismiss(5600);
  };

  try {
    if (payload.audioDataUri && typeof Audio !== "undefined") {
      const audio = new Audio(payload.audioDataUri);
      activeAudio = audio;

      const winAny = window as unknown as {
        AudioContext?: typeof AudioContext;
        webkitAudioContext?: typeof AudioContext;
      };
      const AudioCtxCtor = winAny.AudioContext ?? winAny.webkitAudioContext;
      if (AudioCtxCtor) {
        try {
          if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
            sharedAudioCtx = new AudioCtxCtor();
          }
          if (sharedAudioCtx.state === "suspended") {
            void sharedAudioCtx.resume().catch(() => {});
          }
          const mediaSource = sharedAudioCtx.createMediaElementSource(audio);
          const analyser = sharedAudioCtx.createAnalyser();
          analyser.fftSize = 256;
          analyser.smoothingTimeConstant = 0.72;
          mediaSource.connect(analyser);
          analyser.connect(sharedAudioCtx.destination);
          activeAnalyser = analyser;
          freqBuf = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
          timeBuf = new Uint8Array(new ArrayBuffer(analyser.fftSize));
        } catch {
          activeAnalyser = null;
        }
      }

      audio.onended = markFinished;
      audio.onerror = markFinished;
      void audio.play().catch(() => {
        markFinished();
      });
      return;
    }

    if (
      "speechSynthesis" in window &&
      typeof SpeechSynthesisUtterance !== "undefined"
    ) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(payload.spokenText);
      const effectiveLocale = overrideLocale ?? payload.locale ?? "en";
      utterance.lang =
        effectiveLocale === "es"
          ? "es-ES"
          : effectiveLocale === "pt"
            ? "pt-BR"
            : "en-US";
      utterance.rate = 1.03;
      utterance.onend = markFinished;
      utterance.onerror = markFinished;
      window.speechSynthesis.speak(utterance);

      // Safety watchdog in case speechSynthesis never fires onend
      speechPollTimer = setInterval(() => {
        if (!window.speechSynthesis.speaking) {
          clearTimers();
          markFinished();
        }
      }, 350);
      return;
    }

    // Headless / JSDOM fallback: show notification toast cleanly without audio
    markFinished();
  } catch {
    markFinished();
  }
}
