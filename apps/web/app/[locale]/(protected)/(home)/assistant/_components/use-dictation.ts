"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

type SpeechResult = { isFinal: boolean; 0: { transcript: string } };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<SpeechResult> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

function getRecognition(): (new () => Recognition) | null {
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null) as
    | (new () => Recognition)
    | null;
}

const noop = () => () => {};

/** Voice to text with the browser's own speech recognition. */
export function useDictation({
  locale,
  onText,
  onError,
}: {
  locale: "es" | "en";
  /** Everything heard since `start`, including the unfinished phrase. */
  onText: (text: string) => void;
  onError: (blocked: boolean) => void;
}) {
  const supported = useSyncExternalStore(
    noop,
    () => getRecognition() !== null,
    () => false,
  );
  const [listening, setListening] = useState(false);
  const ref = useRef<Recognition | null>(null);

  useEffect(() => () => ref.current?.abort(), []);

  const start = () => {
    const Ctor = getRecognition();
    if (!Ctor || ref.current) return;
    const rec = new Ctor();
    // The device's regional variant understands local words and accents better.
    rec.lang = navigator.language.startsWith(locale)
      ? navigator.language
      : locale === "es"
        ? "es-MX"
        : "en-US";
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) =>
      onText(
        Array.from(e.results, (r) => r[0].transcript.trim())
          .filter(Boolean)
          .join(" "),
      );
    rec.onerror = (e) => {
      if (e.error !== "no-speech" && e.error !== "aborted") {
        onError(e.error === "not-allowed" || e.error === "service-not-allowed");
      }
    };
    rec.onend = () => {
      ref.current = null;
      setListening(false);
    };
    ref.current = rec;
    setListening(true);
    rec.start();
  };

  /** Drops what is still being heard, so a sent message does not come back. */
  const cancel = () => {
    if (!ref.current) return;
    ref.current.onresult = null;
    ref.current.abort();
  };

  return { supported, listening, start, stop: () => ref.current?.stop(), cancel };
}
