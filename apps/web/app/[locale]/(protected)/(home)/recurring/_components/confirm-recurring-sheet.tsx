"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Calendar, Check, ChevronDown } from "lucide-react";
import { trpc, type RouterOutputs } from "@app/api/client";

import { AccountSwatch, formatMoneyText } from "@/components/finance";
import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { firecentToast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";

import { currencyPrefix, formatDay, todayStr } from "./format";

export type RecurringItem = RouterOutputs["recurring"]["list"]["items"][number];

/** Asks for the real amount, account and date before recording an occurrence. */
export function ConfirmRecurringSheet({
  item,
  onClose,
  onConfirmed,
}: {
  item: RecurringItem | null;
  onClose: () => void;
  onConfirmed: () => Promise<void>;
}) {
  const t = useTranslations("Recurring");
  const tShell = useTranslations("Shell");

  return (
    <ResponsiveSheet
      open={item !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={item ? t("confirmTitle", { name: item.name }) : t("confirm")}
      closeLabel={tShell("close")}
      desktop="dialog"
    >
      {item ? (
        <ConfirmBody
          key={item.id}
          item={item}
          onClose={onClose}
          onConfirmed={onConfirmed}
        />
      ) : null}
    </ResponsiveSheet>
  );
}

function ConfirmBody({
  item,
  onClose,
  onConfirmed,
}: {
  item: RecurringItem;
  onClose: () => void;
  onConfirmed: () => Promise<void>;
}) {
  const locale = useLocale();
  const t = useTranslations("Recurring");
  const tQuick = useTranslations("QuickAdd");
  const options = trpc.records.formOptions.useQuery();

  const [amountStr, setAmountStr] = useState(() => item.amount.toFixed(2));
  const [accountId, setAccountId] = useState(item.accountId);
  const [transferAccountId, setTransferAccountId] = useState(
    item.transferAccountId,
  );
  const [date, setDate] = useState(() => {
    // Confirming ahead of time records it today, not on the future due date.
    const today = todayStr();
    return item.nextDate && item.nextDate < today ? item.nextDate : today;
  });
  const [picker, setPicker] = useState<"from" | "to" | null>(null);

  const isTransfer = item.type === "TRANSFER" && transferAccountId !== null;
  const accounts = (options.data?.accounts ?? []).filter(
    (a) => a.currency === item.currency,
  );

  const confirm = trpc.recurring.confirm.useMutation({
    onSuccess: async () => {
      await onConfirmed();
      firecentToast(t("confirmedToast"));
      onClose();
    },
    onError: () => firecentToast(t("errorToast")),
  });

  const parsed = Number.parseFloat(amountStr);
  const valid =
    Number.isFinite(parsed) &&
    parsed > 0 &&
    date !== "" &&
    (!isTransfer || accountId !== transferAccountId);

  const accountField = (which: "from" | "to") => {
    const selectedId = which === "from" ? accountId : transferAccountId;
    const selected = accounts.find((a) => a.id === selectedId);
    const open = picker === which;
    const label = isTransfer
      ? which === "from"
        ? tQuick("fromAccount")
        : tQuick("toAccount")
      : item.type === "INCOME"
        ? t("receivedIn")
        : t("paidFrom");

    return (
      <div>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setPicker(open ? null : which)}
          className="flex min-h-14 w-full items-center gap-3 px-3.5 py-2 text-left transition-colors hover:bg-accent/60"
        >
          {selected && (
            <AccountSwatch
              type={selected.type}
              color={selected.color}
              hasCard={selected.hasCard}
              size="sm"
            />
          )}
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] leading-tight text-muted-foreground">
              {label}
            </span>
            <span className="block truncate text-[15px] leading-snug font-medium">
              {selected?.name ??
                (which === "from" && selectedId === item.accountId
                  ? item.accountName
                  : tQuick("pickAccount"))}
            </span>
          </span>
          <ChevronDown
            aria-hidden
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-180",
            )}
          />
        </button>

        {open && (
          <div className="max-h-52 divide-y overflow-y-auto border-t bg-muted/25">
            {accounts
              .filter(
                (a) =>
                  !isTransfer ||
                  a.id !== (which === "from" ? transferAccountId : accountId),
              )
              .map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => {
                    if (which === "from") setAccountId(a.id);
                    else setTransferAccountId(a.id);
                    setPicker(null);
                  }}
                  className="flex min-h-11 w-full items-center gap-3 px-3.5 py-2 text-left transition-colors hover:bg-accent"
                >
                  <AccountSwatch
                    type={a.type}
                    color={a.color}
                    hasCard={a.hasCard}
                    size="sm"
                  />
                  <span className="min-w-0 flex-1 truncate text-[14px] font-medium">
                    {a.name}
                  </span>
                  {a.id === selectedId && (
                    <Check
                      aria-hidden
                      className="size-4 shrink-0 text-primary-text"
                    />
                  )}
                </button>
              ))}
          </div>
        )}
      </div>
    );
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid || confirm.isPending) return;
        confirm.mutate({
          id: item.id,
          amount: parsed,
          date,
          accountId: accountId !== item.accountId ? accountId : undefined,
          transferAccountId:
            isTransfer && transferAccountId !== item.transferAccountId
              ? (transferAccountId ?? undefined)
              : undefined,
        });
      }}
      className="flex flex-col gap-4 px-5"
    >
      <div className="flex flex-col items-center gap-1">
        <label className="flex cursor-text items-baseline justify-center gap-1">
          <span className="text-[22px] font-medium text-muted-foreground">
            {currencyPrefix(item.currency)}
          </span>
          <input
            aria-label={t("amount")}
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0.01"
            autoFocus={item.isEstimate}
            value={amountStr}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setAmountStr(e.target.value)}
            onWheel={(e) => e.currentTarget.blur()}
            placeholder="0.00"
            style={{ width: `${Math.max(4, amountStr.length) + 0.5}ch` }}
            className="num rounded-lg border-b-2 border-dashed border-border bg-transparent text-center text-[34px] leading-[44px] font-semibold tracking-[-0.03em] outline-none [appearance:textfield] focus:border-primary [&::-webkit-inner-spin-button]:appearance-none"
          />
        </label>
        <p className="text-[12px] text-muted-foreground">
          {item.isEstimate
            ? t("estimateHint", {
                amount: formatMoneyText(locale, item.amount, item.currency, {
                  tone: "plain",
                }),
              })
            : t("amountHint")}
        </p>
      </div>

      <div className="divide-y overflow-hidden rounded-2xl border bg-card">
        {accountField("from")}
        {isTransfer && accountField("to")}

        <label className="relative flex min-h-14 cursor-pointer items-center gap-3 px-3.5 py-2 transition-colors hover:bg-accent/60">
          <Calendar
            aria-hidden
            className="size-4 w-[30px] shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 flex-1">
            <span className="block text-[11px] leading-tight text-muted-foreground">
              {t("date")}
            </span>
            <span className="block text-[15px] leading-snug font-medium">
              {date ? formatDay(locale, date) : "—"}
            </span>
          </span>
          <input
            type="date"
            aria-label={t("date")}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            onClick={(e) => {
              try {
                e.currentTarget.showPicker?.();
              } catch {
                // Native picker unavailable: the input still accepts typing.
              }
            }}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
        </label>
      </div>

      <div className="flex flex-col gap-2">
        <Button
          type="submit"
          size="touch"
          disabled={!valid || confirm.isPending}
          className="w-full"
        >
          <Check className="size-4" aria-hidden />
          <span>
            {valid
              ? t("recordAmount", {
                  amount: formatMoneyText(locale, parsed, item.currency, {
                    tone: "plain",
                  }),
                })
              : t("confirmNow")}
          </span>
        </Button>
        <p className="text-center text-[12px] text-muted-foreground">
          {t("recordsOnlyNotice")}
        </p>
      </div>
    </form>
  );
}
