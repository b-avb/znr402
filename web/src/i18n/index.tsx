"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { enMessages, type Messages } from "./locales/en";
import { esMessages } from "./locales/es";
import { ptMessages } from "./locales/pt";

export type { Messages };

export type Locale = "en" | "es" | "pt";

export const SUPPORTED_LOCALES: readonly Locale[] = ["en", "es", "pt"];
export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_STORAGE_KEY = "znr402.locale";
const LEGACY_LOCALE_STORAGE_KEY = "aegis402.locale";

export interface LocaleOption {
  readonly code: Locale;
  readonly shortLabel: "EN" | "ES" | "PT";
  readonly nativeName: string;
  readonly speechLang: string;
}

export const LOCALE_OPTIONS: ReadonlyArray<LocaleOption> = [
  { code: "en", shortLabel: "EN", nativeName: "English", speechLang: "en-US" },
  { code: "es", shortLabel: "ES", nativeName: "Español", speechLang: "es-ES" },
  {
    code: "pt",
    shortLabel: "PT",
    nativeName: "Português",
    speechLang: "pt-BR",
  },
];

const MESSAGES_BY_LOCALE: Readonly<Record<Locale, Messages>> = {
  en: enMessages,
  es: esMessages,
  pt: ptMessages,
};

export function isSupportedLocale(value: unknown): value is Locale {
  return value === "en" || value === "es" || value === "pt";
}

export function getMessages(locale: Locale = DEFAULT_LOCALE): Messages {
  return MESSAGES_BY_LOCALE[locale];
}

export function getSpeechLang(locale: Locale = DEFAULT_LOCALE): string {
  const found = LOCALE_OPTIONS.find((opt) => opt.code === locale);
  return found ? found.speechLang : "en-US";
}

function readPersistedLocale(): Locale | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw =
      window.localStorage.getItem(LOCALE_STORAGE_KEY) ??
      window.localStorage.getItem(LEGACY_LOCALE_STORAGE_KEY);
    return isSupportedLocale(raw) ? raw : null;
  } catch {
    return null;
  }
}

function writePersistedLocale(next: Locale): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
  } catch {
    // Ignore storage quota or sandboxed iframe restrictions.
  }
}

function syncDocumentLocale(next: Locale): void {
  if (typeof document === "undefined") {
    return;
  }
  document.documentElement.lang = next;
  document.title = MESSAGES_BY_LOCALE[next].meta.title;
}

export interface I18nContextValue {
  readonly locale: Locale;
  readonly m: Messages;
  readonly setLocale: (next: Locale) => void;
}

const I18nContext = createContext<I18nContextValue | null>(null);

// Standalone fallback store so components rendered directly in unit tests
// without <I18nProvider> default cleanly to English and still react to switches.
let fallbackLocale: Locale = DEFAULT_LOCALE;
const fallbackListeners = new Set<() => void>();

function subscribeFallback(listener: () => void): () => void {
  fallbackListeners.add(listener);
  return () => {
    fallbackListeners.delete(listener);
  };
}

function getFallbackSnapshot(): Locale {
  return fallbackLocale;
}

function getServerSnapshot(): Locale {
  return DEFAULT_LOCALE;
}

function setFallbackLocale(next: Locale): void {
  if (!isSupportedLocale(next) || fallbackLocale === next) {
    return;
  }
  fallbackLocale = next;
  writePersistedLocale(next);
  syncDocumentLocale(next);
  fallbackListeners.forEach((listener) => listener());
}

export function resetFallbackLocaleForTests(): void {
  fallbackLocale = DEFAULT_LOCALE;
  if (typeof document !== "undefined") {
    document.documentElement.lang = DEFAULT_LOCALE;
  }
  fallbackListeners.forEach((listener) => listener());
}

export interface I18nProviderProps {
  readonly children: ReactNode;
  readonly initialLocale?: Locale;
}

export function I18nProvider({ children, initialLocale }: I18nProviderProps) {
  const [locale, setLocaleState] = useState<Locale>(
    initialLocale ?? DEFAULT_LOCALE,
  );

  useEffect(() => {
    if (initialLocale !== undefined) {
      return;
    }
    const saved = readPersistedLocale();
    if (saved && saved !== DEFAULT_LOCALE) {
      setLocaleState(saved);
    }
  }, [initialLocale]);

  useEffect(() => {
    syncDocumentLocale(locale);
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    if (!isSupportedLocale(next)) {
      return;
    }
    setLocaleState(next);
    writePersistedLocale(next);
    syncDocumentLocale(next);
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      m: MESSAGES_BY_LOCALE[locale],
      setLocale,
    }),
    [locale, setLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  const externalLocale = useSyncExternalStore(
    subscribeFallback,
    getFallbackSnapshot,
    getServerSnapshot,
  );

  return useMemo<I18nContextValue>(() => {
    if (ctx) {
      return ctx;
    }
    return {
      locale: externalLocale,
      m: MESSAGES_BY_LOCALE[externalLocale],
      setLocale: setFallbackLocale,
    };
  }, [ctx, externalLocale]);
}
