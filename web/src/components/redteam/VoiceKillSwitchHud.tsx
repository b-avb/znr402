"use client";

import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { useI18n } from "@/i18n";
import type { VoiceAudioTelemetryFrame } from "@/lib/voice-hud-session";
import {
  readVoicePlaybackTelemetry,
  setVoiceHudOpenState,
} from "@/lib/voice-playback-monitor";

export type VoiceHudPhase =
  | "idle"
  | "calibrating"
  | "listening"
  | "transcribing"
  | "signing-chain"
  | "verdict-allowed"
  | "verdict-blocked"
  | "verdict-unrecognized"
  | "error";

export interface VoiceKillSwitchHudProps {
  readonly open: boolean;
  readonly phase: VoiceHudPhase;
  readonly transcript: string | null;
  readonly detailMessage: string | null;
  readonly readTelemetry: (() => VoiceAudioTelemetryFrame) | null;
  readonly onAnalyzeNow: () => void;
  readonly onSpeakAgain: () => void;
  readonly onClose: () => void;
}

interface RgbTriplet {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

function resolveHudAccent(phase: VoiceHudPhase, voiceLocked: boolean): RgbTriplet {
  switch (phase) {
    case "verdict-blocked":
    case "error":
      return { r: 244, g: 63, b: 94 }; // Rose-500 crimson lock
    case "verdict-allowed":
    case "signing-chain":
      return { r: 52, g: 211, b: 153 }; // Emerald-400 consensus
    case "verdict-unrecognized":
      return { r: 251, g: 191, b: 36 }; // Amber-400
    case "transcribing":
      return { r: 99, g: 102, b: 241 }; // Indigo-500 neural Scribe analysis
    case "listening":
      return voiceLocked
        ? { r: 45, g: 212, b: 191 } // Teal-400 active voice lock
        : { r: 56, g: 189, b: 248 }; // Sky-400 Stark Jarvis cyan
    default:
      return { r: 161, g: 161, b: 170 }; // Zinc-400 calibrating
  }
}

export function VoiceKillSwitchHud({
  open,
  phase,
  transcript,
  detailMessage,
  readTelemetry,
  onAnalyzeNow,
  onSpeakAgain,
  onClose,
}: VoiceKillSwitchHudProps) {
  const { m } = useI18n();
  const hud = m.redteam.voiceHud;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [liveVoiceLocked, setLiveVoiceLocked] = useState(false);
  const [liveDb, setLiveDb] = useState(-60);
  const [remainingSec, setRemainingSec] = useState(7.2);

  useEffect(() => {
    setVoiceHudOpenState(open);
    return () => {
      if (open) {
        setVoiceHudOpenState(false);
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      setLiveVoiceLocked(false);
      setLiveDb(-60);
      setRemainingSec(7.2);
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

    const logicalSize = 236;
    const dpr =
      typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    canvas.width = logicalSize * dpr;
    canvas.height = logicalSize * dpr;

    let rafId = 0;
    let lastUiSync = 0;
    const startTs =
      typeof performance !== "undefined" ? performance.now() : Date.now();

    const draw = (now: number) => {
      const t = (now - startTs) / 1000;
      const telemetry = phase === "listening" && readTelemetry ? readTelemetry() : null;
      const outPlayback =
        phase === "verdict-blocked" ? readVoicePlaybackTelemetry() : null;

      const rms = telemetry
        ? telemetry.rms
        : outPlayback?.playing
          ? outPlayback.rms
          : phase === "transcribing" || phase === "signing-chain"
            ? 0.28 + 0.16 * Math.sin(t * 6.2)
            : phase === "verdict-blocked"
              ? 0.24 * Math.exp(-((t % 1.6) * 2.0))
              : phase === "verdict-allowed"
                ? 0.22 + 0.06 * Math.sin(t * 2.8)
                : 0.08 + 0.03 * Math.sin(t * 2.0);

      const voiceLocked = telemetry?.voiceLocked ?? false;
      if (now - lastUiSync > 90 && telemetry) {
        lastUiSync = now;
        setLiveVoiceLocked(voiceLocked);
        setLiveDb(Math.round(telemetry.decibels));
        setRemainingSec(
          Math.max(0, (telemetry.maxDurationMs - telemetry.elapsedMs) / 1000),
        );
      }

      const { r, g, b } = resolveHudAccent(phase, voiceLocked);
      const cx = logicalSize / 2;
      const cy = logicalSize / 2;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, logicalSize, logicalSize);

      // 1. Ambient plasma halo
      const haloRadius = 86 + rms * 28;
      const halo = ctx.createRadialGradient(cx, cy, 14, cx, cy, haloRadius);
      halo.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(0.22 + rms * 0.28).toFixed(3)})`);
      halo.addColorStop(0.58, `rgba(${r}, ${g}, ${b}, ${(0.07 + rms * 0.1).toFixed(3)})`);
      halo.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, haloRadius, 0, Math.PI * 2);
      ctx.fill();

      // 2. Outer rotating precision reticle (72 micro-ticks)
      const outerRadius = 104;
      const tickCount = 72;
      const rotSpeed = phase === "transcribing" ? 1.15 : 0.24;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(t * rotSpeed);
      for (let i = 0; i < tickCount; i++) {
        const angle = (i / tickCount) * Math.PI * 2;
        const isMajor = i % 6 === 0;
        const innerTick = outerRadius - (isMajor ? 6.5 : 3.2);
        ctx.strokeStyle = isMajor
          ? `rgba(${r}, ${g}, ${b}, 0.42)`
          : "rgba(255, 255, 255, 0.11)";
        ctx.lineWidth = isMajor ? 1.2 : 0.85;
        ctx.beginPath();
        ctx.moveTo(Math.cos(angle) * innerTick, Math.sin(angle) * innerTick);
        ctx.lineTo(Math.cos(angle) * outerRadius, Math.sin(angle) * outerRadius);
        ctx.stroke();
      }
      ctx.restore();

      // 3. Counter-rotating tactical orbital arcs (3 segments)
      const arcRadius = 90;
      const counterSpeed =
        phase === "transcribing" || phase === "signing-chain" ? -2.35 : -0.48;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(t * counterSpeed);
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.36)`;
      ctx.lineWidth = 1.25;
      for (let s = 0; s < 3; s++) {
        const startA = (s * Math.PI * 2) / 3;
        const endA = startA + Math.PI * 0.36;
        ctx.beginPath();
        ctx.arc(0, 0, arcRadius, startA, endA);
        ctx.stroke();
      }
      ctx.restore();

      // 4. 64-vector mirrored radial FFT spectrum ring
      const barCount = 64;
      const baseBarRadius = 51;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.lineCap = "round";
      for (let i = 0; i < barCount; i++) {
        // Mirror index so left/right hemispheres react symmetrically like Jarvis
        const symIdx = i < 32 ? i * 2 : (63 - i) * 2;
        let mag = 0;
        if (telemetry) {
          mag = telemetry.spectrum[Math.min(63, symIdx)] ?? 0;
        } else if (outPlayback?.playing) {
          mag = outPlayback.spectrum[Math.min(63, symIdx)] ?? 0;
        } else if (phase === "transcribing" || phase === "signing-chain") {
          mag = 0.25 + 0.38 * Math.abs(Math.sin(t * 5.4 + i * 0.28));
        } else if (phase === "verdict-blocked") {
          mag = 0.32 * Math.exp(-((t % 1.4) * 2.2)) * (0.6 + 0.4 * Math.cos(i * 0.5));
        } else {
          mag = 0.05 + 0.04 * Math.sin(t * 2.4 + i * 0.22);
        }

        const barLen = 2.2 + mag * 31;
        const angle = (i / barCount) * Math.PI * 2 - Math.PI / 2;
        const x1 = Math.cos(angle) * baseBarRadius;
        const y1 = Math.sin(angle) * baseBarRadius;
        const x2 = Math.cos(angle) * (baseBarRadius + barLen);
        const y2 = Math.sin(angle) * (baseBarRadius + barLen);

        const alpha = Math.min(0.95, 0.28 + mag * 0.78);
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 1.85;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      ctx.restore();

      // 5. Inner dark-glass acoustic sphere + live time-domain oscilloscope wave
      const coreRadius = 39 + rms * 8.5;
      ctx.fillStyle = "rgba(11, 11, 13, 0.9)";
      ctx.beginPath();
      ctx.arc(cx, cy, coreRadius, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(0.55 + rms * 0.4).toFixed(3)})`;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      ctx.arc(cx, cy, coreRadius, 0, Math.PI * 2);
      ctx.stroke();

      // Live voice waveform inside core sphere
      const waveSpan = (coreRadius - 7) * 2;
      const startX = cx - waveSpan / 2;
      const samples = 64;
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.92)`;
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      for (let i = 0; i < samples; i++) {
        const normX = i / (samples - 1);
        const windowEnv = Math.sin(normX * Math.PI); // Smooth pin at sphere edges
        let sampleVal = 0;
        if (telemetry) {
          sampleVal = (telemetry.waveform[i] ?? 0) * 2.6;
        } else if (outPlayback?.playing) {
          sampleVal = (outPlayback.waveform[i] ?? 0) * 2.4;
        } else if (phase === "transcribing" || phase === "signing-chain") {
          sampleVal = 0.42 * Math.sin(t * 9 + i * 0.35);
        } else if (phase === "verdict-blocked") {
          sampleVal = 0.55 * Math.exp(-((t % 1.4) * 2.4)) * Math.sin(t * 18 + i * 0.5);
        } else {
          sampleVal = 0.1 * Math.sin(t * 3.2 + i * 0.25);
        }
        const px = startX + normX * waveSpan;
        const py =
          cy + Math.max(-1, Math.min(1, sampleVal)) * windowEnv * (coreRadius * 0.56);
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
  }, [open, phase, readTelemetry]);

  let dotClass = "bg-sky-400";
  let headlineText = hud.listeningIdle;
  let headlineColor = "text-zinc-100";

  if (phase === "calibrating") {
    dotClass = "bg-zinc-400";
    headlineText = hud.calibrating;
  } else if (phase === "listening") {
    dotClass = liveVoiceLocked ? "bg-teal-400" : "bg-sky-400";
    headlineText = liveVoiceLocked ? hud.voiceDetected : hud.listeningIdle;
    headlineColor = liveVoiceLocked ? "text-teal-300" : "text-sky-300";
  } else if (phase === "transcribing") {
    dotClass = "bg-indigo-400";
    headlineText = hud.transcribing;
    headlineColor = "text-indigo-300";
  } else if (phase === "signing-chain") {
    dotClass = "bg-emerald-400";
    headlineText = hud.signingChain;
    headlineColor = "text-emerald-300";
  } else if (phase === "verdict-allowed") {
    dotClass = "bg-emerald-400";
    headlineText = hud.verdictAllowed;
    headlineColor = "text-emerald-400";
  } else if (phase === "verdict-blocked") {
    dotClass = "bg-rose-500";
    headlineText = hud.verdictBlocked;
    headlineColor = "text-rose-400";
  } else if (phase === "verdict-unrecognized") {
    dotClass = "bg-amber-400";
    headlineText = hud.verdictUnrecognized;
    headlineColor = "text-amber-300";
  } else if (phase === "error") {
    dotClass = "bg-rose-500";
    headlineText = hud.micErrorTitle;
    headlineColor = "text-rose-400";
  }

  const busy = phase === "transcribing" || phase === "signing-chain";

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) {
          onClose();
        }
      }}
      titleId="voice-killswitch-hud-title"
      maxWidthClass="max-w-[408px]"
    >
      <div className="divide-y divide-white/[0.06] bg-[#0B0B0D]">
        {/* Header Hairline */}
        <div className="flex items-center justify-between px-5 py-3.5">
          <div className="flex items-center gap-2">
            <span
              className={[
                "h-1.5 w-1.5 rounded-full",
                dotClass,
                phase === "listening" || busy ? "animate-pulse" : "",
              ].join(" ")}
              aria-hidden="true"
            />
            <h2
              id="voice-killswitch-hud-title"
              className="font-mono text-[11px] font-medium uppercase tracking-[0.07em] text-zinc-300"
            >
              {hud.headerTitle}
            </h2>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label={hud.closeAria}
            className="rounded p-1 text-zinc-500 transition-colors hover:bg-white/[0.05] hover:text-zinc-200 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Center Jarvis Acoustic Visualizer Stage */}
        <div className="flex flex-col items-center px-5 py-6">
          <canvas
            ref={canvasRef}
            style={{ width: 236, height: 236 }}
            aria-hidden="true"
            className="select-none"
          />

          <p
            className={[
              "mt-2 font-mono text-[12px] font-medium uppercase tracking-[0.06em]",
              headlineColor,
            ].join(" ")}
          >
            {headlineText}
          </p>

          <p className="mt-1.5 font-mono text-[11px] text-zinc-400">
            {phase === "listening"
              ? `${liveDb} dB · ${remainingSec.toFixed(1)}s`
              : transcript !== null
                ? transcript.trim().length > 0
                  ? hud.heardLabel(transcript)
                  : hud.noSpeechHeard
                : "\u00A0"}
          </p>
        </div>

        {/* Single-Line Command Prompt or Policy Detail */}
        <div className="px-5 py-3 text-center text-[12px] text-zinc-400">
          {detailMessage ?? hud.promptHint}
        </div>

        {/* Footer Controls */}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-5 py-3.5">
          <span className="font-mono text-[11px] text-zinc-500">
            {hud.invariantNote}
          </span>

          <div className="flex items-center gap-2">
            {phase === "listening" || phase === "calibrating" ? (
              <>
                <Button variant="ghost" size="sm" onClick={onClose}>
                  {hud.cancelBtn}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={phase !== "listening"}
                  onClick={onAnalyzeNow}
                >
                  {hud.analyzeNowBtn}
                </Button>
              </>
            ) : phase === "verdict-allowed" ? (
              <Button variant="primary" size="sm" onClick={onClose}>
                {hud.doneBtn}
              </Button>
            ) : busy ? (
              <Button variant="secondary" size="sm" loading disabled>
                {hud.analyzeNowBtn}
              </Button>
            ) : (
              <>
                <Button variant="ghost" size="sm" onClick={onClose}>
                  {hud.closeBtn}
                </Button>
                <Button variant="primary" size="sm" onClick={onSpeakAgain}>
                  {hud.speakAgainBtn}
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
