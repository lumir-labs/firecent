"use client";

import { useState, type ReactNode } from "react";
import {
  ArrowRight,
  ChevronDown,
  CircleCheck,
  Loader2,
  Pencil,
  RotateCcw,
  Undo2,
} from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";

import { trpc } from "@app/api/client";
import type {
  AssistantListItem,
  AssistantRecordItem,
  AssistantUiBlock,
} from "@app/api/assistant-types";
import {
  AccountSwatch,
  CategoryIcon,
  Money,
  NatureBar,
  NatureSwatch,
  TransactionRow,
  localizeCategoryName,
  resolveTransferFlow,
  type AccountType,
} from "@/components/finance";
import { NATURE_BG, NATURE_KEY } from "@/components/finance/utils";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";

type Block<T extends AssistantUiBlock["type"]> = Extract<AssistantUiBlock, { type: T }>;

const FOLDED_ROWS = 5;

export function WidgetCard({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <article
      className={cn("overflow-hidden rounded-2xl border bg-card shadow-xs", className)}
    >
      {children}
    </article>
  );
}

function WidgetHeader({ title, aside }: { title: string; aside?: ReactNode }) {
  return (
    <header className="flex items-center justify-between gap-3 px-4 pt-3.5 pb-2">
      <h3 className="min-w-0 truncate text-[15px] font-semibold">{title}</h3>
      {aside && (
        <span className="num shrink-0 text-[13px] text-muted-foreground">{aside}</span>
      )}
    </header>
  );
}

function WidgetLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="flex min-h-11 items-center justify-center gap-1.5 border-t text-[13px] font-medium text-primary-text transition-colors hover:bg-accent/60"
    >
      {children}
      <ArrowRight className="size-3.5" aria-hidden />
    </Link>
  );
}

function ShowMore({
  open,
  hidden,
  onToggle,
}: {
  open: boolean;
  hidden: number;
  onToggle: () => void;
}) {
  const t = useTranslations("Assistant.widgets");
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="flex min-h-11 w-full items-center justify-center gap-1 border-t text-[13px] font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
    >
      {open ? t("showLess") : t("showMore", { count: String(hidden) })}
      <ChevronDown
        aria-hidden
        className={cn("size-3.5 transition-transform", open && "rotate-180")}
      />
    </button>
  );
}

function RecordRow({
  record,
  secondary,
  onOpen,
}: {
  record: AssistantRecordItem;
  secondary?: string;
  onOpen?: (id: number) => void;
}) {
  const locale = useLocale();
  const format = useFormatter();
  const t = useTranslations("Assistant.widgets");
  const category = record.category
    ? localizeCategoryName(record.category, locale)
    : t("uncategorized");
  const title = record.payee ?? record.note ?? category;
  return (
    <TransactionRow
      title={title}
      category={{
        name: category,
        icon: record.category?.icon ?? null,
        color: record.category?.color,
      }}
      account={record.account.name}
      accountColor={record.account.color}
      transfer={
        record.transfer
          ? resolveTransferFlow(record.amount, record.account, record.transferAccount)
          : undefined
      }
      note={record.transfer ? record.note : null}
      amount={record.amount}
      currency={record.currency}
      kind={record.transfer ? "TRANSFER" : record.type}
      date={
        record.date
          ? format.dateTime(new Date(`${record.date}T00:00:00Z`), {
              day: "numeric",
              month: "short",
              year: "2-digit",
              timeZone: "UTC",
            })
          : undefined
      }
      secondary={secondary}
      onClick={onOpen ? () => onOpen(record.id) : undefined}
    />
  );
}

export function RecordListWidget({
  block,
  onOpen,
}: {
  block: Block<"record_list">;
  onOpen: (id: number) => void;
}) {
  const t = useTranslations("Assistant.widgets");
  const [open, setOpen] = useState(false);
  const { items, near, byAmount } = block;

  // Folded: exact matches first, and always room for a couple of close ones.
  const foldedItems = items.slice(0, FOLDED_ROWS);
  const foldedNear = near.slice(0, Math.max(2, FOLDED_ROWS - items.length));
  const shownItems = open ? items : foldedItems;
  const shownNear = open ? near : foldedNear;
  const hidden =
    items.length + near.length - foldedItems.length - foldedNear.length;
  const target = byAmount ? Number(block.filters[0]) : 0;

  return (
    <WidgetCard>
      <WidgetHeader
        title={block.title}
        aside={byAmount ? undefined : t("count", { count: block.total })}
      />
      {block.filters.length > 0 && (
        <ul className="flex flex-wrap gap-1.5 px-4 pb-2.5">
          {block.filters.map((f) => (
            <li
              key={f}
              className="num rounded-full bg-muted px-2.5 py-1 text-[12px] font-medium"
            >
              {f}
            </li>
          ))}
        </ul>
      )}
      {block.totals.some((x) => x.income > 0 || x.expense > 0) && (
        <div className="flex flex-wrap gap-x-6 gap-y-1 px-4 pb-3 text-[13px] text-muted-foreground">
          {block.totals.map((x) => (
            <div key={x.currency} className="flex flex-wrap gap-x-6 gap-y-1">
              {x.expense > 0 && (
                <span>
                  {t("spent")}{" "}
                  <Money
                    value={x.expense}
                    currency={x.currency}
                    className="text-[15px] font-semibold text-foreground"
                  />
                </span>
              )}
              {x.income > 0 && (
                <span>
                  {t("received")}{" "}
                  <Money
                    value={x.income}
                    currency={x.currency}
                    className="text-[15px] font-semibold text-positive"
                  />
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      {byAmount && items.length === 0 && (
        <p className="border-t px-4 py-3 text-[13px] text-muted-foreground">
          {t("noExact")}
        </p>
      )}
      {shownItems.length > 0 && (
        <div className="divide-y border-t">
          {shownItems.map((r) => (
            <RecordRow key={r.id} record={r} onOpen={onOpen} />
          ))}
        </div>
      )}
      {shownNear.length > 0 && (
        <>
          <p className="border-t bg-muted/50 px-4 py-2 text-[12px] font-medium text-muted-foreground">
            {t("near")}
          </p>
          <div className="divide-y border-t">
            {shownNear.map((r) => {
              const diff = Math.abs(r.amount) - target;
              return (
                <RecordRow
                  key={r.id}
                  record={r}
                  onOpen={onOpen}
                  secondary={`${diff > 0 ? "+" : "−"}${Math.abs(diff).toFixed(2)}`}
                />
              );
            })}
          </div>
        </>
      )}
      {hidden > 0 && (
        <ShowMore open={open} hidden={hidden} onToggle={() => setOpen((v) => !v)} />
      )}
      {block.href && block.total > items.length && (
        <WidgetLink href={block.href}>
          {t("viewAll", { count: String(block.total) })}
        </WidgetLink>
      )}
    </WidgetCard>
  );
}

/** A record the assistant saved. Reads the live record, so later edits show. */
export function RecordSavedWidget({
  block,
  onOpen,
}: {
  block: Block<"record_saved">;
  onOpen: (id: number) => void;
}) {
  const t = useTranslations("Assistant.widgets");
  const utils = trpc.useUtils();
  const { id } = block.record;
  const live = trpc.records.get.useQuery(
    { id },
    { retry: false, staleTime: 10_000 },
  );
  const removed = live.error?.data?.code === "NOT_FOUND";
  const record: AssistantRecordItem =
    live.data && !removed
      ? { ...live.data, payee: live.data.payee?.name ?? null }
      : block.record;

  const refresh = () =>
    Promise.all([
      utils.records.invalidate(),
      utils.accounts.invalidate(),
      utils.dashboard.invalidate(),
      utils.budgets.invalidate(),
    ]);
  const onError = () => toast.error(t("actionFailed"));
  const undo = trpc.records.delete.useMutation({ onSuccess: refresh, onError });
  const restore = trpc.records.restore.useMutation({ onSuccess: refresh, onError });
  const busy = undo.isPending || restore.isPending;

  return (
    <WidgetCard>
      <header className="flex items-center gap-2 px-4 pt-3.5 pb-1 text-[13px] font-medium">
        {removed ? (
          <Undo2 className="size-4 text-muted-foreground" aria-hidden />
        ) : (
          <CircleCheck className="size-4 text-positive" aria-hidden />
        )}
        <span className={cn(removed ? "text-muted-foreground" : "text-positive")}>
          {removed
            ? t("undone")
            : block.action === "created"
              ? t("created")
              : t("updated")}
        </span>
      </header>
      <div className={cn(removed && "opacity-50")}>
        <RecordRow record={record} onOpen={removed ? undefined : onOpen} />
      </div>
      {block.duplicateOfId !== null && !removed && (
        <div className="mx-4 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-warning/10 px-3 py-2 text-[13px]">
          <span>{t("duplicate")}</span>
          <button
            type="button"
            onClick={() => onOpen(block.duplicateOfId!)}
            className="font-medium underline underline-offset-2"
          >
            {t("viewOther")}
          </button>
        </div>
      )}
      <footer className="flex gap-1 border-t px-2 py-1.5">
        {removed ? (
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => restore.mutate({ id })}
            className="h-10 px-3 text-[13px]"
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : <RotateCcw className="size-4" />}
            {t("restore")}
          </Button>
        ) : (
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpen(id)}
              className="h-10 px-3 text-[13px]"
            >
              <Pencil className="size-4" />
              {t("review")}
            </Button>
            {block.action === "created" && (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => undo.mutate({ id })}
                className="h-10 px-3 text-[13px] text-muted-foreground"
              >
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Undo2 className="size-4" />}
                {t("undo")}
              </Button>
            )}
          </>
        )}
      </footer>
    </WidgetCard>
  );
}

export function MonthOverviewWidget({ block }: { block: Block<"month_overview"> }) {
  const t = useTranslations("Assistant.widgets");
  const tNature = useTranslations("Finance.nature");
  const format = useFormatter();
  const { currency, natures, topCategories, month } = block;
  const planned = natures.some((n) => n.planned !== null);
  const split = natures.filter((n) => n.spent > 0);
  const splitTotal = split.reduce((s, n) => s + n.spent, 0);
  const topSpent = topCategories[0]?.spent ?? 0;
  const label = format.dateTime(new Date(`${month}-01T00:00:00Z`), {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

  return (
    <WidgetCard>
      <WidgetHeader title={label.charAt(0).toUpperCase() + label.slice(1)} />
      <dl className="grid grid-cols-3 gap-2 px-4 pb-4">
        {[
          { label: t("income"), value: block.income },
          { label: t("expenses"), value: block.expense },
          { label: t("net"), value: block.income - block.expense, net: true },
        ].map((x) => (
          <div key={x.label} className="min-w-0">
            <dt className="text-[12px] text-muted-foreground">{x.label}</dt>
            <dd>
              <Money
                value={x.value}
                currency={currency}
                dimCents="small"
                className={cn(
                  "text-[16px] font-semibold sm:text-[18px]",
                  x.net && (x.value < 0 ? "text-destructive" : "text-positive"),
                )}
              />
            </dd>
          </div>
        ))}
      </dl>

      {planned ? (
        <div className="space-y-3.5 border-t px-4 py-4">
          {natures.map((n) => (
            <NatureBar
              key={n.nature}
              nature={n.nature}
              spent={n.spent}
              planned={n.planned ?? 0}
              currency={currency}
            />
          ))}
        </div>
      ) : splitTotal > 0 ? (
        <div className="space-y-2.5 border-t px-4 py-4">
          <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full" aria-hidden>
            {split.map((n) => (
              <span
                key={n.nature}
                className={NATURE_BG[n.nature]}
                style={{ width: `${(n.spent / splitTotal) * 100}%` }}
              />
            ))}
          </div>
          <ul className="flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
            {split.map((n) => (
              <li key={n.nature} className="flex items-center gap-1.5">
                <NatureSwatch nature={n.nature} />
                {tNature(NATURE_KEY[n.nature])}
                <Money
                  value={n.spent}
                  currency={currency}
                  className="text-muted-foreground"
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {topCategories.length > 0 && (
        <div className="border-t py-2">
          <h4 className="px-4 pt-1.5 pb-1 text-[13px] font-medium text-muted-foreground">
            {t("topCategories")}
          </h4>
          {topCategories.map((c) => {
            const row = (
              <>
                <CategoryIcon icon={c.icon} color={c.color} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-3 text-[14px]">
                    <span className="truncate font-medium">{c.name}</span>
                    <Money value={c.spent} currency={currency} className="font-medium" />
                  </span>
                  <span className="mt-1.5 block h-1 rounded-full bg-muted" aria-hidden>
                    <span
                      className="block h-full rounded-full bg-primary/70"
                      style={{ width: `${Math.max(2, (c.spent / topSpent) * 100)}%` }}
                    />
                  </span>
                </span>
              </>
            );
            const cls = "flex min-h-13 items-center gap-3 px-4 py-2";
            return c.id === null ? (
              <div key="none" className={cls}>
                {row}
              </div>
            ) : (
              <Link
                key={c.id}
                href={`/transactions?month=${month}&category=${c.id}`}
                className={cn(cls, "transition-colors hover:bg-accent/60")}
              >
                {row}
              </Link>
            );
          })}
        </div>
      )}
      <WidgetLink href={`/transactions?month=${month}`}>{t("viewMonth")}</WidgetLink>
    </WidgetCard>
  );
}

function ListItemRow({
  item,
  kind,
}: {
  item: AssistantListItem;
  kind: Block<"item_list">["kind"];
}) {
  const tFinance = useTranslations("Finance");
  const subtitle = [
    item.accountType ? tFinance(`accountType.${item.accountType as AccountType}`) : null,
    item.subtitle,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Link
      href={item.href}
      className="flex min-h-15 items-center gap-3 px-4 py-2.5 transition-colors hover:bg-accent/60"
    >
      {kind === "accounts" ? (
        <span className="grid w-11 shrink-0 place-items-center">
          <AccountSwatch type={item.accountType as AccountType} color={item.color} />
        </span>
      ) : (
        <CategoryIcon icon={item.icon} color={item.color} />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium">{item.title}</span>
        <span className="num block truncate text-[12px] text-muted-foreground">
          {subtitle}
        </span>
        {item.progress != null && (
          <span className="mt-1.5 block h-1 rounded-full bg-muted" aria-hidden>
            <span
              className="block h-full rounded-full bg-positive"
              style={{ width: `${item.progress}%` }}
            />
          </span>
        )}
      </span>
      <Money
        value={item.amount}
        currency={item.currency}
        size="row"
        weight="semibold"
        tone={kind === "accounts" ? "plain" : "movement"}
      />
    </Link>
  );
}

export function ItemListWidget({ block }: { block: Block<"item_list"> }) {
  const t = useTranslations("Assistant.widgets");
  const [open, setOpen] = useState(false);
  const shown = open ? block.items : block.items.slice(0, FOLDED_ROWS + 1);
  const hidden = block.items.length - (FOLDED_ROWS + 1);
  return (
    <WidgetCard>
      <WidgetHeader title={block.title} aside={block.items.length} />
      <div className="divide-y border-t">
        {shown.map((item) => (
          <ListItemRow key={item.id} item={item} kind={block.kind} />
        ))}
      </div>
      {hidden > 0 && (
        <ShowMore open={open} hidden={hidden} onToggle={() => setOpen((v) => !v)} />
      )}
      <WidgetLink href={block.href}>{t("openSection")}</WidgetLink>
    </WidgetCard>
  );
}
