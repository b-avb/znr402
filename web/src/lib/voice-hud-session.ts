export interface VoiceAudioTelemetryFrame {
  /** Normalized RMS amplitude in [0, 1] */
  readonly rms: number;
  /** Approximate decibel readout in [-60, 0] */
  readonly decibels: number;
  /** True once user speech energy crosses the VAD voice threshold */
  readonly voiceLocked: boolean;
  /** True on the current frame if voice energy is actively present */
  readonly speakingNow: boolean;
  /** Elapsed recording time in ms */
  readonly elapsedMs: number;
  /** Max recording window in ms */
  readonly maxDurationMs: number;
  /** 64 normalized FFT frequency magnitudes in [0, 1] */
  readonly spectrum: Float32Array;
  /** 64 normalized time-domain waveform samples in [-1, 1] */
  readonly waveform: Float32Array;
}

export interface CapturedVoiceClip {
  readonly audioBase64?: string;
  readonly mimeType?: string;
  readonly transcriptFallback?: string;
}

export interface InteractiveVoiceSessionHandle {
  readonly result: Promise<CapturedVoiceClip | null>;
  readonly readTelemetry: () => VoiceAudioTelemetryFrame;
  readonly finishNow: () => void;
  readonly cancel: () => void;
}

const SPECTRUM_BINS = 64;
const WAVEFORM_SAMPLES = 64;
const VAD_RMS_THRESHOLD = 0.024;
const VAD_MIN_SPEECH_MS = 180;
const VAD_TRAILING_SILENCE_MS = 980;
const DEFAULT_MAX_DURATION_MS = 7200;

export async function startInteractiveVoiceSession(params?: {
  readonly locale?: "en" | "es" | "pt";
  readonly maxDurationMs?: number;
  readonly onAutoVadComplete?: () => void;
}): Promise<InteractiveVoiceSessionHandle> {
  const locale = params?.locale ?? "en";
  const maxDurationMs = params?.maxDurationMs ?? DEFAULT_MAX_DURATION_MS;

  if (typeof window === "undefined" || typeof navigator === "undefined") {
    throw new Error("Microphone capture is only available in browser sessions.");
  }

  let recognitionTranscript = "";
  type BrowserSpeechRecognitionCtor = new () => {
    lang: string;
    interimResults: boolean;
    maxAlternatives: number;
    onresult: ((ev: { results?: ArrayLike<ArrayLike<{ transcript?: string }>> }) => void) | null;
    onerror: (() => void) | null;
    start: () => void;
    stop: () => void;
  };

  const winAny = window as unknown as {
    SpeechRecognition?: BrowserSpeechRecognitionCtor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionCtor;
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };

  const startSpeechRecognition = () => {
    const RecCtor = winAny.SpeechRecognition ?? winAny.webkitSpeechRecognition;
    if (!RecCtor) {
      return null;
    }
    try {
      const instance = new RecCtor();
      instance.lang =
        locale === "es" ? "es-ES" : locale === "pt" ? "pt-BR" : "en-US";
      instance.interimResults = true;
      instance.maxAlternatives = 1;
      instance.onresult = (ev) => {
        const first = ev.results?.[0]?.[0]?.transcript;
        if (first) {
          recognitionTranscript = first;
        }
      };
      instance.onerror = () => {};
      instance.start();
      return instance;
    } catch {
      return null;
    }
  };

  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    throw new Error(
      "Microphone capture (MediaRecorder) is unavailable in this browser.",
    );
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const errName = err instanceof DOMException ? err.name : "";
    if (
      errName === "NotAllowedError" ||
      errName === "SecurityError" ||
      /permission\s*denied|not\s*allowed/i.test(rawMsg)
    ) {
      throw new Error(
        "Microphone access blocked by browser. Allow Microphone in the URL bar site settings and reload the page.",
      );
    }
    throw err instanceof Error ? err : new Error(rawMsg);
  }

  // Wire Web Audio API AnalyserNode for 60fps real-time Jarvis HUD telemetry
  let audioCtx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let freqBytes: Uint8Array<ArrayBuffer> | null = null;
  let timeBytes: Uint8Array<ArrayBuffer> | null = null;

  const AudioCtxCtor = winAny.AudioContext ?? winAny.webkitAudioContext;
  if (AudioCtxCtor) {
    try {
      audioCtx = new AudioCtxCtor();
      if (audioCtx.state === "suspended") {
        void audioCtx.resume().catch(() => {});
      }
      const source = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.76;
      source.connect(analyser);
      freqBytes = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      timeBytes = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    } catch {
      analyser = null;
    }
  }

  const spectrumOut = new Float32Array(SPECTRUM_BINS);
  const waveformOut = new Float32Array(WAVEFORM_SAMPLES);

  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();
  let lastSampleAt = startedAt;
  let cumulativeSpeechMs = 0;
  let trailingSilenceMs = 0;
  let voiceLocked = false;
  let smoothedRms = 0;
  let cancelled = false;
  let settled = false;

  const recInstance = startSpeechRecognition();

  const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
    ? "audio/webm;codecs=opus"
    : "audio/webm";
  const recorder = new MediaRecorder(stream, { mimeType });
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) {
      chunks.push(ev.data);
    }
  };

  let stopRecorderTrigger: (() => void) | null = null;

  const cleanupMedia = () => {
    try {
      recInstance?.stop();
    } catch {
      // Ignore
    }
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Ignore
      }
    }
    if (audioCtx && audioCtx.state !== "closed") {
      void audioCtx.close().catch(() => {});
    }
  };

  const finishNow = () => {
    if (settled) {
      return;
    }
    settled = true;
    stopRecorderTrigger?.();
  };

  const cancel = () => {
    if (settled) {
      return;
    }
    cancelled = true;
    settled = true;
    stopRecorderTrigger?.();
  };

  const readTelemetry = (): VoiceAudioTelemetryFrame => {
    const now =
      typeof performance !== "undefined" ? performance.now() : Date.now();
    const dt = Math.min(100, Math.max(0, now - lastSampleAt));
    lastSampleAt = now;
    const elapsedMs = Math.max(0, now - startedAt);

    let frameRms = 0;
    if (analyser && freqBytes && timeBytes) {
      analyser.getByteFrequencyData(freqBytes);
      analyser.getByteTimeDomainData(timeBytes);

      let sumSq = 0;
      for (let i = 0; i < timeBytes.length; i++) {
        const centered = ((timeBytes[i] ?? 128) - 128) / 128;
        sumSq += centered * centered;
      }
      frameRms = Math.sqrt(sumSq / timeBytes.length);

      // Map human vocal band (bins 1..80) onto 64 radial HUD bars
      for (let i = 0; i < SPECTRUM_BINS; i++) {
        const binIdx = Math.min(
          freqBytes.length - 1,
          1 + Math.floor((i / SPECTRUM_BINS) * 76),
        );
        spectrumOut[i] = (freqBytes[binIdx] ?? 0) / 255;
      }

      const step = Math.max(1, Math.floor(timeBytes.length / WAVEFORM_SAMPLES));
      for (let i = 0; i < WAVEFORM_SAMPLES; i++) {
        const raw = timeBytes[Math.min(timeBytes.length - 1, i * step)] ?? 128;
        waveformOut[i] = (raw - 128) / 128;
      }
    }

    smoothedRms = smoothedRms * 0.68 + frameRms * 0.32;
    const speakingNow = frameRms >= VAD_RMS_THRESHOLD;

    if (!settled && analyser) {
      if (speakingNow) {
        cumulativeSpeechMs += dt;
        trailingSilenceMs = 0;
        if (cumulativeSpeechMs >= VAD_MIN_SPEECH_MS) {
          voiceLocked = true;
        }
      } else if (voiceLocked) {
        trailingSilenceMs += dt;
        if (trailingSilenceMs >= VAD_TRAILING_SILENCE_MS && elapsedMs >= 950) {
          params?.onAutoVadComplete?.();
          finishNow();
        }
      }
    }

    const clampedRms = Math.min(1, smoothedRms * 4.2);
    const decibels =
      frameRms > 0.0005
        ? Math.max(-60, Math.min(0, 20 * Math.log10(frameRms * 2.4)))
        : -60;

    return {
      rms: clampedRms,
      decibels,
      voiceLocked,
      speakingNow,
      elapsedMs,
      maxDurationMs,
      spectrum: spectrumOut,
      waveform: waveformOut,
    };
  };

  // Run background 30Hz VAD watchdog even if tab animation slows down
  const vadInterval = setInterval(() => {
    if (settled) {
      return;
    }
    readTelemetry();
  }, 45);

  const maxTimer = setTimeout(() => {
    finishNow();
  }, maxDurationMs);

  const result = new Promise<CapturedVoiceClip | null>((resolve, reject) => {
    recorder.onstop = async () => {
      clearInterval(vadInterval);
      clearTimeout(maxTimer);
      cleanupMedia();

      if (cancelled) {
        resolve(null);
        return;
      }

      try {
        const blob = new Blob(chunks, { type: mimeType });
        const arrayBuf = await blob.arrayBuffer();
        const bytes = new Uint8Array(arrayBuf);
        let binary = "";
        for (let i = 0; i < bytes.byteLength; i++) {
          binary += String.fromCharCode(bytes[i]!);
        }
        const audioBase64 = btoa(binary);
        resolve({
          audioBase64,
          mimeType,
          ...(recognitionTranscript
            ? { transcriptFallback: recognitionTranscript }
            : {}),
        });
      } catch (e: unknown) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    };

    stopRecorderTrigger = () => {
      try {
        if (recorder.state !== "inactive") {
          recorder.stop();
        } else {
          clearInterval(vadInterval);
          clearTimeout(maxTimer);
          cleanupMedia();
          resolve(null);
        }
      } catch {
        clearInterval(vadInterval);
        clearTimeout(maxTimer);
        cleanupMedia();
        resolve(null);
      }
    };

    recorder.start(120);
  });

  return {
    result,
    readTelemetry,
    finishNow,
    cancel,
  };
}
