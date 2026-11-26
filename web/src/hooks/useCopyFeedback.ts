"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface UseCopyFeedbackResult {
  readonly copied: boolean;
  readonly copyText: (value: string) => Promise<void>;
}

export function useCopyFeedback(timeoutMs = 1500): UseCopyFeedbackResult {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const copyText = useCallback(
    async (value: string) => {
      try {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current);
        }
        timerRef.current = setTimeout(() => {
          setCopied(false);
        }, timeoutMs);
      } catch {
        // Clipboard API unavailable in restricted browser contexts.
      }
    },
    [timeoutMs],
  );

  return { copied, copyText };
}
