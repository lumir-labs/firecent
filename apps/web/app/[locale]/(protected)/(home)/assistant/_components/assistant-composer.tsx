"use client";

import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type ReactNode,
} from "react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Lock,
  Mic,
  Plus,
  Square,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { trpc } from "@app/api/client";
import type {
  PreparedAttachment,
  StoredAttachmentMeta,
} from "@app/api/assistant-types";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  PdfPasswordRequiredError,
  PdfWrongPasswordError,
  prepareAttachmentFile,
} from "@/lib/assistant/file-parser";
import { cn } from "@/lib/utils";
import { useDictation } from "./use-dictation";

const IMAGE_TYPES = "image/png,image/jpeg,image/webp";
const DOCUMENT_TYPES =
  ".pdf,.xlsx,.xls,.csv,.tsv,application/pdf,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel";
const MAX_FILES = 4;

/* ── Attachments ─────────────────────────────────────────────────────── */

export function useAttachments() {
  const t = useTranslations("Assistant");
  const [files, setFiles] = useState<PreparedAttachment[]>([]);
  const [parsing, setParsing] = useState(false);
  const [locked, setLocked] = useState<{ file: File; wrong: boolean } | null>(null);

  const add = async (incoming: FileList | File[], password?: string) => {
    const room = MAX_FILES - files.length;
    const batch = Array.from(incoming).slice(0, room);
    if (batch.length === 0) return;
    setParsing(true);
    try {
      for (const file of batch) {
        try {
          const ready = await prepareAttachmentFile(file, { password });
          setFiles((prev) => [...prev, ready].slice(0, MAX_FILES));
          setLocked(null);
        } catch (err) {
          if (
            err instanceof PdfPasswordRequiredError ||
            err instanceof PdfWrongPasswordError
          ) {
            setLocked({ file, wrong: err instanceof PdfWrongPasswordError });
          } else {
            toast.error(err instanceof Error ? err.message : t("fileParseError"));
          }
        }
      }
    } finally {
      setParsing(false);
    }
  };

  return {
    files,
    parsing,
    locked,
    add,
    unlock: (password: string) => {
      if (locked) void add([locked.file], password);
    },
    dismissLocked: () => setLocked(null),
    remove: (index: number) =>
      setFiles((prev) => prev.filter((_, i) => i !== index)),
    clear: () => {
      setFiles([]);
      setLocked(null);
    },
  };
}

export type Attachments = ReturnType<typeof useAttachments>;

export function AttachmentIcon({ kind }: { kind: StoredAttachmentMeta["kind"] }) {
  const Icon =
    kind === "image" || kind === "pdf_images"
      ? ImageIcon
      : kind === "spreadsheet" || kind === "csv"
        ? FileSpreadsheet
        : FileText;
  return <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
}

function AttachmentTray({ attachments }: { attachments: Attachments }) {
  const t = useTranslations("Assistant");
  const [password, setPassword] = useState("");
  const { files, parsing, locked } = attachments;
  if (files.length === 0 && !parsing && !locked) return null;

  return (
    <div className="flex flex-wrap items-center gap-2 px-2 pt-2">
      {files.map((file, i) => {
        const preview = file.kind === "image" ? file.images?.[0] : undefined;
        return preview ? (
          <div key={i} className="relative size-16 overflow-hidden rounded-xl bg-muted">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={preview} alt={file.name} className="size-full object-cover" />
            <button
              type="button"
              aria-label={t("removeAttachment")}
              onClick={() => attachments.remove(i)}
              className="absolute top-1 right-1 grid size-6 place-items-center rounded-full bg-black/60 text-white"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : (
          <div
            key={i}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-muted pr-1 pl-3 text-[13px]"
          >
            <AttachmentIcon kind={file.kind} />
            <span className="max-w-44 truncate font-medium">{file.name}</span>
            <button
              type="button"
              aria-label={t("removeAttachment")}
              onClick={() => attachments.remove(i)}
              className="grid size-8 place-items-center rounded-lg text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>
        );
      })}
      {parsing && (
        <span className="inline-flex h-10 items-center gap-2 rounded-xl bg-muted px-3 text-[13px] text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          {t("parsingFile")}
        </span>
      )}
      {locked && !parsing && (
        <div className="flex w-full flex-wrap items-center gap-2 rounded-xl bg-warning/10 px-3 py-2 text-[13px]">
          <Lock className="size-4 shrink-0 text-warning" aria-hidden />
          <span className="min-w-0 flex-1 basis-40">
            {t(locked.wrong ? "pdfWrongPassword" : "pdfPasswordNeeded", {
              name: locked.file.name,
            })}
          </span>
          <Input
            type="password"
            value={password}
            autoComplete="off"
            aria-label={t("pdfPasswordPlaceholder")}
            placeholder={t("pdfPasswordPlaceholder")}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                attachments.unlock(password);
                setPassword("");
              }
            }}
            className="h-9 w-40 bg-card text-[13px]"
          />
          <Button
            type="button"
            size="sm"
            disabled={!password.trim()}
            onClick={() => {
              attachments.unlock(password);
              setPassword("");
            }}
          >
            {t("unlock")}
          </Button>
          <button
            type="button"
            aria-label={t("removeAttachment")}
            onClick={attachments.dismissLocked}
            className="grid size-8 place-items-center text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

/* ── Model picker ────────────────────────────────────────────────────── */

function ModelPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useTranslations("Assistant.models");
  const models = trpc.assistant.models.useQuery(undefined, { staleTime: Infinity });
  const options = models.data ?? [];
  const current = options.find((m) => m.id === value);

  // A remembered model that left the catalog falls back to Auto.
  useEffect(() => {
    if (models.data && value !== "auto" && !current) onChange("auto");
  }, [models.data, value, current, onChange]);

  const item = (id: string, label: string, hint: string) => (
    <DropdownMenuItem
      key={id}
      onClick={() => onChange(id)}
      className="flex items-start gap-3 rounded-lg px-2.5 py-2"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-medium">{label}</span>
        <span className="block text-[12px] text-muted-foreground">{hint}</span>
      </span>
      {value === id && <Check className="mt-0.5 size-4 text-primary-text" />}
    </DropdownMenuItem>
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("choose")}
        className="inline-flex h-10 max-w-40 min-w-0 items-center gap-1 rounded-full px-3 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <span className="truncate">{current?.label ?? "Auto"}</span>
        <ChevronDown className="size-3.5 shrink-0" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" className="w-72 rounded-xl">
        <DropdownMenuGroup>{item("auto", "Auto", t("autoHint"))}</DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("preferLabel")}</DropdownMenuLabel>
          {options.map((m) =>
            item(
              m.id,
              m.label,
              m.vision ? `${t(`hints.${m.hint}`)} · ${t("vision")}` : t(`hints.${m.hint}`),
            ),
          )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* ── Composer ────────────────────────────────────────────────────────── */

export function AssistantComposer({
  value,
  onChange,
  onSubmit,
  onStop,
  running,
  attachments,
  placeholder,
  locale,
  model,
  onModelChange,
  children,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  running: boolean;
  attachments: Attachments;
  placeholder: string;
  locale: "es" | "en";
  model: string;
  onModelChange: (value: string) => void;
  children?: ReactNode;
}) {
  const t = useTranslations("Assistant");
  const textRef = useRef<HTMLTextAreaElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const documentRef = useRef<HTMLInputElement>(null);
  const typedRef = useRef("");

  const dictation = useDictation({
    locale,
    onText: (heard) => onChange([typedRef.current, heard].filter(Boolean).join(" ")),
    onError: (blocked) =>
      toast.error(t(blocked ? "dictation.blocked" : "dictation.failed")),
  });

  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [value]);

  const canSend =
    !running &&
    !attachments.parsing &&
    (value.trim().length > 0 || attachments.files.length > 0);
  const submit = () => {
    if (!canSend) return;
    dictation.cancel();
    onSubmit();
  };

  const onPaste = (e: ClipboardEvent) => {
    if (e.clipboardData.files.length === 0) return;
    e.preventDefault();
    void attachments.add(e.clipboardData.files);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="rounded-[26px] border bg-card p-1.5 shadow-lg shadow-black/5 transition-colors focus-within:border-ring/60 dark:shadow-black/30"
    >
      {[
        { ref: imageRef, accept: IMAGE_TYPES },
        { ref: documentRef, accept: DOCUMENT_TYPES },
      ].map(({ ref, accept }) => (
        <input
          key={accept}
          ref={ref}
          type="file"
          accept={accept}
          multiple
          hidden
          onChange={(e) => {
            // Copied first: clearing the input empties its live FileList.
            const picked = Array.from(e.target.files ?? []);
            e.target.value = "";
            void attachments.add(picked);
          }}
        />
      ))}
      <AttachmentTray attachments={attachments} />
      <textarea
        ref={textRef}
        rows={1}
        value={value}
        maxLength={12_000}
        placeholder={dictation.listening ? t("dictation.listening") : placeholder}
        aria-label={placeholder}
        onChange={(e) => {
          if (dictation.listening) dictation.cancel();
          onChange(e.target.value);
        }}
        onPaste={onPaste}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
        className="block max-h-42 min-h-11 w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[16px] leading-6 outline-none placeholder:text-muted-foreground focus-visible:outline-none"
      />
      <div className="flex items-center gap-1">
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={t("attachFile")}
            className="grid size-10 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Plus className="size-5" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" className="w-64 rounded-xl">
            <DropdownMenuItem
              onClick={() => imageRef.current?.click()}
              className="gap-3 rounded-lg px-2.5 py-2.5 text-[14px]"
            >
              <ImageIcon className="size-4" aria-hidden />
              {t("attachPhoto")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => documentRef.current?.click()}
              className="gap-3 rounded-lg px-2.5 py-2.5 text-[14px]"
            >
              <FileText className="size-4" aria-hidden />
              {t("attachStatement")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <ModelPicker value={model} onChange={onModelChange} />
        <div className="ml-auto flex items-center gap-1">
          {children}
          {dictation.supported && !running && (
            <button
              type="button"
              aria-pressed={dictation.listening}
              aria-label={t(dictation.listening ? "dictation.stop" : "dictation.start")}
              onClick={() => {
                if (dictation.listening) return dictation.stop();
                typedRef.current = value.trim();
                dictation.start();
              }}
              className={cn(
                "grid size-10 place-items-center rounded-full transition-colors",
                dictation.listening
                  ? "animate-pulse bg-destructive/12 text-destructive"
                  : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <Mic className="size-5" aria-hidden />
            </button>
          )}
          {running ? (
            <button
              type="button"
              onClick={onStop}
              aria-label={t("stop")}
              className="grid size-10 place-items-center rounded-full bg-foreground text-background transition active:scale-95"
            >
              <Square className="size-3.5 fill-current" aria-hidden />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!canSend}
              aria-label={t("send")}
              className="grid size-10 place-items-center rounded-full bg-primary text-primary-foreground transition active:scale-95 disabled:bg-muted disabled:text-muted-foreground"
            >
              <ArrowUp className="size-5" aria-hidden />
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
