"use client";

import { useLocale, useTranslations } from "next-intl";
import { trpc } from "@app/api/client";

import {
  CategoryIcon,
  SectionHeader,
  formatMoneyText,
} from "@/components/finance";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

import { formatDay } from "./format";

/**
 * Past occurrences. With `recurringId` it lists one recurring (detail panel);
 * without it, every recurring, and rows open their detail.
 */
export function RecurringHistory({
  recurringId,
  onSelect,
}: {
  recurringId?: number;
  onSelect?: (recurringId: number) => void;
}) {
  const locale = useLocale();
  const t = useTranslations("Recurring");
  const query = trpc.recurring.history.useQuery({ id: recurringId });
  const rows = query.data ?? [];
  const single = recurringId !== undefined;

  const money = (amount: number, currency: string) =>
    formatMoneyText(locale, amount, currency, { tone: "plain" });

  const recorded = rows.filter((r) => r.status === "CONFIRMED");
  const total = recorded.reduce((sum, r) => sum + r.amount, 0);

  return (
    <section className="flex flex-col gap-2">
      <SectionHeader title={t("historyTitle")} />
      {single && recorded.length > 0 && (
        <p className="text-[12px] text-muted-foreground">
          {t("historyTotal", {
            count: String(recorded.length),
            total: money(total, recorded[0]!.currency),
          })}
        </p>
      )}

      {query.isPending ? (
        <Skeleton className="h-20 w-full rounded-2xl" />
      ) : (
        <Card variant="plain" className="shrink-0 divide-y overflow-hidden">
          {query.isError ? (
            <button
              type="button"
              onClick={() => query.refetch()}
              className="w-full p-4 text-left text-[14px] text-muted-foreground"
            >
              {t("retry")}
            </button>
          ) : rows.length === 0 ? (
            <p className="p-4 text-[14px] text-muted-foreground">
              {t("historyEmpty")}
            </p>
          ) : (
            rows.map((row) => {
              const counted = row.status === "CONFIRMED";
              const detail = counted
                ? row.accountName
                : row.status === "SKIPPED"
                  ? t("historySkipped")
                  : t("historyDeleted");
              const body = (
                <>
                  {!single && (
                    <CategoryIcon
                      icon={row.category?.icon}
                      color={row.category?.color}
                      size="sm"
                    />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium">
                      {single ? formatDay(locale, row.date) : row.name}
                    </span>
                    <span className="block truncate text-[12px] text-muted-foreground">
                      {single
                        ? detail
                        : `${formatDay(locale, row.date)} · ${detail}`}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "num shrink-0 text-[14px] font-semibold",
                      row.type === "INCOME" && counted && "text-positive",
                      !counted && "text-muted-foreground line-through",
                    )}
                  >
                    {row.type === "INCOME" ? "+" : ""}
                    {money(row.amount, row.currency)}
                  </span>
                </>
              );
              const cls = "flex w-full items-center gap-3 px-4 py-3 text-left";

              // Deleted templates have no detail to open: the panel stays closed.
              return onSelect ? (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => onSelect(row.recurringId)}
                  className={cn(cls, "transition-colors hover:bg-accent/50")}
                >
                  {body}
                </button>
              ) : (
                <div key={row.id} className={cls}>
                  {body}
                </div>
              );
            })
          )}
        </Card>
      )}
    </section>
  );
}
