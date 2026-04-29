import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVSCodeApi } from "@/hooks/useVSCodeApi";
import type { ExtensionAlertSeverityLabel } from "@/types/webviewMessages";

/** Tipos mínimos para reconocimiento de voz (prefijo webkit en Chromium). */
type SpeechRecognitionResultLike = { readonly isFinal: boolean; readonly 0: { readonly transcript: string } };
type SpeechRecognitionEventLike = { readonly resultIndex: number; readonly results: ArrayLike<SpeechRecognitionResultLike> };

interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((this: SpeechRecognitionLike, ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((this: SpeechRecognitionLike, ev: Event) => void) | null;
  onend: ((this: SpeechRecognitionLike, ev: Event) => void) | null;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

function getTranscriptFromResultEvent(ev: SpeechRecognitionEventLike): string {
  let text = "";
  for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
    const r = ev.results[i];
    if (r?.[0]?.transcript) {
      text += r[0].transcript;
    }
  }
  return text.trim();
}

export interface UseVoiceAssistantResult {
  /** `extensionSeverity: "Advertencia"` requerido para que Sabina hable (regla Sprint 2). */
  speak: (text: string, options?: { extensionSeverity?: ExtensionAlertSeverityLabel }) => void;
  startListening: (onResult: (text: string) => void) => void;
  stopListening: () => void;
  isListening: boolean;
  isSpeaking: boolean;
  ttsSupported: boolean;
  sttSupported: boolean;
}

/**
 * TTS vía extensión Node (`say`); STT con APIs del navegador donde existan.
 */
export function useVoiceAssistant(): UseVoiceAssistantResult {
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const { api, postToExtension } = useVSCodeApi();

  const ttsSupported = useMemo(() => Boolean(api), [api]);
  const sttSupported = useMemo(() => Boolean(getSpeechRecognitionCtor()), []);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const onResultRef = useRef<(text: string) => void>(() => {});
  const isListeningRef = useRef(false);
  const speakDoneTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    isListeningRef.current = isListening;
  }, [isListening]);

  const speak = useCallback(
    (text: string, options?: { extensionSeverity?: ExtensionAlertSeverityLabel }) => {
      if (!api || typeof window === "undefined") return;
      const trimmed = text.trim();
      if (!trimmed) return;

      if (speakDoneTimeoutRef.current !== null) {
        window.clearTimeout(speakDoneTimeoutRef.current);
        speakDoneTimeoutRef.current = null;
      }

      postToExtension({
        type: "TEXT_TO_SPEECH_REQUEST",
        payload: { text: trimmed, extensionSeverity: options?.extensionSeverity },
      });

      setIsSpeaking(true);
      const ms = Math.min(60_000, Math.max(1_200, trimmed.length * 55));
      speakDoneTimeoutRef.current = window.setTimeout(() => {
        speakDoneTimeoutRef.current = null;
        setIsSpeaking(false);
      }, ms);
    },
    [api, postToExtension]
  );

  const detachRecognition = useCallback(() => {
    const r = recognitionRef.current;
    recognitionRef.current = null;
    if (!r) return;
    r.onresult = null;
    r.onerror = null;
    r.onend = null;
    try {
      r.abort();
    } catch {
      try {
        r.stop();
      } catch {
        /* sin-op */
      }
    }
  }, []);

  const stopListening = useCallback(() => {
    detachRecognition();
    if (isListeningRef.current) {
      setIsListening(false);
    }
  }, [detachRecognition]);

  const startListening = useCallback(
    (onResult: (text: string) => void) => {
      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor || typeof window === "undefined") {
        onResult("");
        return;
      }

      stopListening();
      onResultRef.current = onResult;

      const recognition = new Ctor();
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.lang = "es-ES";
      recognition.maxAlternatives = 1;

      recognition.onresult = (ev) => {
        const transcript = getTranscriptFromResultEvent(ev);
        onResultRef.current(transcript);
      };

      recognition.onerror = () => {
        setIsListening(false);
        onResultRef.current("");
      };

      recognition.onend = () => {
        setIsListening(false);
        if (recognitionRef.current === recognition) {
          recognitionRef.current = null;
        }
      };

      recognitionRef.current = recognition;
      try {
        recognition.start();
        setIsListening(true);
      } catch {
        recognitionRef.current = null;
        setIsListening(false);
        onResult("");
      }
    },
    [stopListening]
  );

  useEffect(() => {
    return () => {
      if (typeof window !== "undefined" && speakDoneTimeoutRef.current !== null) {
        window.clearTimeout(speakDoneTimeoutRef.current);
        speakDoneTimeoutRef.current = null;
      }
      detachRecognition();
    };
  }, [detachRecognition]);

  return {
    speak,
    startListening,
    stopListening,
    isListening,
    isSpeaking,
    ttsSupported,
    sttSupported,
  };
}
