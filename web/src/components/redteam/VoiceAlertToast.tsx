"use client";

import { Mic, Volume2, X } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/i18n";
import {
  dismissVoiceNotification,
  getVoicePlaybackSnapshot,
  playMonitoredVoiceAlert,
  readVoicePlaybackTelemetry,
  setVoiceToastHovered,
  subscribeVoicePlayback,
} from "@/lib/voice-playback-monitor";

export interface VoiceAlertToastProps {
  /** Suppress floating toast while the full-screen Jarvis Voice Kill-Switch HUD is open */
  readonly suppressed?: boolean;
  readonly canTriggerKillSwitch: boolean;
  readonly onOpenKillSwitch: () => void;
}

const SERVER_SNAPSHOT = {
  visible: false,
  playing: false,
  hudOpen: false,
  payload: null,
  startedAt: 0,
} as const;

export function VoiceAlertToast({
  suppressed = false,
  canTriggerKillSwitch,
  onOpenKillSwitch,
}: VoiceAlertToastProps) {
  const { locale, m } = useI18n();
  const rt = m.redteam;
  const hud = rt.voiceHud;

  const snap = useSyncExternalStore(
    subscribeVoicePlayback,
    getVoicePlaybackSnapshot,
    () => SERVER_SNAPSHOT,
  );

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const open =
    snap.visible && snap.payload !== null && !suppressed && !snap.hudOpen;

  useEffect(() => {
    if (!open) {
      return;
    }
    if (
      typeof navigator !== "undefined" &&
      /jsdom/i.test(navigator.userAgent)
    ) {
      return;
    }

    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) {
      return;
    }

    const logicalSize = 72;
    const dpr =
      typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    canvas.width = logicalSize * dpr;
    canvas.height = logicalSize * dpr;

    const evType = snap.payload?.eventType;
    const accent =
      evType === "voice_policy_blocked"
        ? { r: 244, g: 63, b: 94 } // Rose crimson
        : evType === "quarantine_created"
          ? { r: 251, g: 191, b: 36 } // Amber quarantine
          : { r: 45, g: 212, b: 191 }; // Stark Jarvis emerald-cyan

    let rafId = 0;
    const startTs =
      typeof performance !== "undefined" ? performance.now() : Date.now();

    const draw = (now: number) => {
      const t = (now - startTs) / 1000;
      const telemetry = readVoicePlaybackTelemetry();
      const rms = telemetry.playing
        ? telemetry.rms
        : 0.06 + 0.02 * Math.sin(t * 2.2);

      const { r, g, b } = accent;
      const cx = logicalSize / 2;
      const cy = logicalSize / 2;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, logicalSize, logicalSize);

      // 1. Voice Aura radial plasma glow
      const haloR = 26 + rms * 10;
      const halo = ctx.createRadialGradient(cx, cy, 4, cx, cy, haloR);
      halo.addColorStop(
        0,
        `rgba(${r}, ${g}, ${b}, ${(0.28 + rms * 0.42).toFixed(3)})`,
      );
      halo.addColorStop(
        0.62,
        `rgba(${r}, ${g}, ${b}, ${(0.09 + rms * 0.14).toFixed(3)})`,
      );
      halo.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, haloR, 0, Math.PI * 2);
      ctx.fill();

      // 2. Counter-rotating precision reticle ring
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(t * (telemetry.playing ? 0.85 : 0.25));
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.34)`;
      ctx.lineWidth = 1;
      for (let s = 0; s < 3; s++) {
        const a0 = (s * Math.PI * 2) / 3;
        ctx.beginPath();
        ctx.arc(0, 0, 31.5, a0, a0 + Math.PI * 0.38);
        ctx.stroke();
      }
      ctx.restore();

      // 3. 36-vector mirrored radial FFT voice aura
      const bars = 36;
      const baseR = 15.5;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.lineCap = "round";
      for (let i = 0; i < bars; i++) {
        const symIdx =
          i < 18 ? Math.floor((i / 18) * 56) : Math.floor(((35 - i) / 18) * 56);
        const mag = telemetry.playing
          ? (telemetry.spectrum[Math.min(63, symIdx)] ?? 0)
          : 0.05 + 0.03 * Math.sin(t * 2.4 + i * 0.3);
        const barLen = 1.4 + mag * 12.5;
        const angle = (i / bars) * Math.PI * 2 - Math.PI / 2;
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(0.96, 0.32 + mag * 0.78).toFixed(3)})`;
        ctx.lineWidth = 1.45;
        ctx.beginPath();
        ctx.moveTo(Math.cos(angle) * baseR, Math.sin(angle) * baseR);
        ctx.lineTo(
          Math.cos(angle) * (baseR + barLen),
          Math.sin(angle) * (baseR + barLen),
        );
        ctx.stroke();
      }
      ctx.restore();

      // 4. Inner acoustic sphere + live spoken waveform
      const coreR = 12.5 + rms * 3.2;
      ctx.fillStyle = "rgba(11, 11, 13, 0.92)";
      ctx.beginPath();
      ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(0.58 + rms * 0.4).toFixed(3)})`;
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
      ctx.stroke();

      const span = (coreR - 2.5) * 2;
      const startX = cx - span / 2;
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.95)`;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      for (let i = 0; i < 32; i++) {
        const normX = i / 31;
        const env = Math.sin(normX * Math.PI);
        const wSample = telemetry.playing
          ? (telemetry.waveform[i * 2] ?? 0) * 2.2
          : 0.08 * Math.sin(t * 3 + i * 0.35);
        const px = startX + normX * span;
        const py =
          cy + Math.max(-1, Math.min(1, wSample)) * env * (coreR * 0.56);
        if (i === 0) {
          ctx.moveTo(px, py);
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();

      ctx.restore();
      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [open, snap.payload?.eventType]);

  if (!open || !snap.payload) {
    return null;
  }

  const payload = snap.payload;
  const evType = payload.eventType;
  const dotClass =
    evType === "voice_policy_blocked"
      ? "bg-rose-500"
      : evType === "quarantine_created"
        ? "bg-amber-400"
        : "bg-teal-400";

  return (
    <aside
      role="status"
      aria-live="polite"
      onMouseEnter={() => setVoiceToastHovered(true)}
      onMouseLeave={() => setVoiceToastHovered(false)}
      className="fixed bottom-5 right-5 z-40 w-[calc(100vw-2.5rem)] max-w-[388px] divide-y divide-white/[0.06] rounded-xl border border-white/[0.09] bg-[#0B0B0D]/95 shadow-2xl backdrop-blur-md"
    >
      <div className="flex items-start gap-3.5 p-4">
        <canvas
          ref={canvasRef}
          style={{ width: 72, height: 72 }}
          aria-hidden="true"
          className="shrink-0 select-none"
        />

        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span
                className={[
                  "h-1.5 w-1.5 rounded-full",
                  dotClass,
                  snap.playing ? "animate-pulse" : "",
                ].join(" ")}
                aria-hidden="true"
              />
              <span className="font-mono text-[10px] font-medium uppercase tracking-[0.07em] text-zinc-300">
                {snap.playing ? hud.alertSpeaking : hud.alertComplete}
              </span>
            </div>

            <button
              type="button"
              onClick={dismissVoiceNotification}
              aria-label={hud.closeBtn}
              className="rounded p-0.5 text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <p className="mt-1.5 line-clamp-3 text-[12px] leading-relaxed text-zinc-200">
            {payload.spokenText}
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 px-4 py-2.5">
        <button
          type="button"
          onClick={() => playMonitoredVoiceAlert(payload, locale)}
          className="inline-flex items-center gap-1.5 font-mono text-[11px] text-zinc-400 transition-colors hover:text-zinc-100"
        >
          <Volume2 className="h-3.5 w-3.5" />
          <span>{rt.evidence.replayAlert}</span>
        </button>

        {canTriggerKillSwitch ? (
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<Mic className="h-3 w-3" />}
            onClick={() => {
              dismissVoiceNotification();
              onOpenKillSwitch();
            }}
          >
            {rt.voiceKillSwitchBtn}
          </Button>
        ) : null}
      </div>
    </aside>
  );
}
