"use client";

import { useCallback, useSyncExternalStore } from "react";

const KEY = "firecent.assistant.model";
const EVENT = "firecent-assistant-model";

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(EVENT, onChange);
  };
}

/** Preferred model, remembered on this device. "auto" by default. */
export function useAssistantModel() {
  const model = useSyncExternalStore(
    subscribe,
    () => window.localStorage.getItem(KEY) ?? "auto",
    () => "auto",
  );
  const setModel = useCallback((value: string) => {
    window.localStorage.setItem(KEY, value);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [model, setModel] as const;
}
