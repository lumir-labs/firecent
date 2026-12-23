"use client";

import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export type Money = (v: number) => string;

export function Panel({
  question,
  answer,
  className,
  children,
  table,
}: {
  question: string;
  answer: string;
  className?: string;
  children: ReactNode;
  table?: { head: string[]; rows: string[][] };
}) {
  const t = useTranslations("Analytics");
  const [asTable, setAsTable] = useState(false);
  return (
    <Card variant="plain" className={cn("min-w-0 gap-4 p-5", className)}>
      <div>
        <h3 className="text-[13px] text-muted-foreground">{question}</h3>
        <p className="mt-1 text-[17px] leading-[23px] font-semibold">{answer}</p>
      </div>
      {asTable && table ? (
        <div className="max-h-80 overflow-auto text-[13px]">
          <table className="w-full">
            <thead>
              <tr className="border-b text-[12px] text-muted-foreground">
                {table.head.map((h, i) => (
                  <th key={h} className={cn("py-1.5 font-medium", i ? "text-right" : "text-left")}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {table.rows.map((r) => (
                <tr key={r[0]}>
                  {r.map((c, i) => (
                    <td key={i} className={cn("num py-1.5", i > 0 && "text-right")}>
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        children
      )}
      {table && (
        <Button
          variant="text"
          size="sm"
          onClick={() => setAsTable((v) => !v)}
          className="mt-auto self-start px-0"
        >
          {asTable ? t("viewAsChart") : t("viewAsTable")}
        </Button>
      )}
    </Card>
  );
}

export type Key = { label: string; color: string; dashed?: boolean };

export function Legend({ items }: { items: Key[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
      {items.map((k) => (
        <li key={k.label} className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="w-4 border-t-2"
            style={{ borderColor: k.color, borderStyle: k.dashed ? "dashed" : "solid" }}
          />
          {k.label}
        </li>
      ))}
    </ul>
  );
}

type TipProps = {
  active?: boolean;
  payload?: readonly { dataKey?: unknown; value?: unknown }[];
  label?: string | number;
  keys: Record<string, Key>;
  title: (label: string) => string;
  money: Money;
};

export function Tip({ active, payload, label, keys, title, money }: TipProps) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border bg-popover px-3 py-2 text-[12px] text-popover-foreground shadow-md">
      <p className="mb-1 font-medium first-letter:uppercase">{title(String(label))}</p>
      {payload.map((p) => {
        const k = keys[String(p.dataKey)];
        if (!k || typeof p.value !== "number") return null;
        return (
          <p key={String(p.dataKey)} className="flex items-center gap-2">
            <span
              aria-hidden
              className="w-3 border-t-2"
              style={{ borderColor: k.color, borderStyle: k.dashed ? "dashed" : "solid" }}
            />
            <span className="text-muted-foreground">{k.label}</span>
            <span className="num ml-auto pl-3 font-medium">{money(p.value)}</span>
          </p>
        );
      })}
    </div>
  );
}

export const axis = { tickLine: false, axisLine: false, tickMargin: 8 } as const;

export function useCompact(currency: string) {
  const locale = useLocale();
  return (v: number) => {
    const n = new Intl.NumberFormat(locale.startsWith("es") ? "es-US" : locale, {
      notation: Math.abs(v) >= 10_000 ? "compact" : "standard",
      maximumFractionDigits: 1,
    }).format(Math.abs(v));
    return `${v < 0 ? "−" : ""}${currency === "USD" ? "$" : ""}${n}`;
  };
}
