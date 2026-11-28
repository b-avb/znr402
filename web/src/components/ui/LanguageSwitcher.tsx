"use client";

import { LOCALE_OPTIONS, useI18n } from "@/i18n";

export function LanguageSwitcher() {
  const { locale, m, setLocale } = useI18n();

  return (
    <div
      role="group"
      aria-label={m.shell.languageGroupAria}
      className="inline-flex items-center gap-0.5"
    >
      {LOCALE_OPTIONS.map((opt) => {
        const active = locale === opt.code;
        return (
          <button
            key={opt.code}
            type="button"
            lang={opt.code}
            aria-pressed={active}
            aria-label={`${opt.nativeName} (${opt.shortLabel})`}
            title={opt.nativeName}
            onClick={() => setLocale(opt.code)}
            className={[
              "h-6 rounded px-1 font-mono text-[10px] tracking-wide transition-colors sm:px-1.5 sm:text-[11px]",
              "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40",
              active
                ? "bg-white/[0.08] font-medium text-zinc-100"
                : "text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-300",
            ].join(" ")}
          >
            {opt.shortLabel}
          </button>
        );
      })}
    </div>
  );
}
