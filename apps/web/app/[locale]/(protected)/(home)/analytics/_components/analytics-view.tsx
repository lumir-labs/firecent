"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { keepPreviousData } from "@tanstack/react-query";
import { ChartNoAxesColumnIncreasing } from "lucide-react";
import { trpc } from "@app/api/client";

import { PageHeader, StateBlock } from "@/components/finance";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { CardsSection } from "./cards-section";
import { OutlookSection } from "./outlook-section";
import { localToday, monthPeriod, type Period } from "./period";
import { PeriodPicker } from "./period-picker";
import { PeriodSection } from "./period-section";
import { TodaySection } from "./today-section";

const TABS = ["today", "outlook", "period", "cards"] as const;
type Tab = (typeof TABS)[number];

export function AnalyticsView() {
  const t = useTranslations("Analytics");
  const tShell = useTranslations("Shell");
  const [today] = useState(localToday);
  const [tab, setTab] = useState<Tab>("today");
  const [period, setPeriod] = useState<Period>(() => {
    const [y, m] = today.split("-").map(Number) as [number, number];
    return monthPeriod(y, m - 1);
  });

  const now = trpc.analytics.today.useQuery({ today });
  const outlook = trpc.analytics.outlook.useQuery(
    { today },
    { enabled: tab === "outlook" || tab === "cards" },
  );
  const overview = trpc.analytics.overview.useQuery(
    { ...period, today },
    { enabled: tab === "period", placeholderData: keepPreviousData },
  );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t("title")} back="/more" backLabel={tShell("nav.more")} />
      <div className="min-w-0 px-5 lg:px-0">
        {now.data && !now.data.hasHistory ? (
          <StateBlock
            kind="empty"
            icon={ChartNoAxesColumnIncreasing}
            title={t("emptyTitle")}
            body={t("emptyBody")}
          />
        ) : (
          <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="gap-5">
            <TabsList className="w-full rounded-xl p-1 group-data-horizontal/tabs:h-11 lg:w-[32rem]">
              {TABS.map((k) => (
                <TabsTrigger key={k} value={k} className="rounded-lg px-1 text-[13px]">
                  {t(`tabs.${k}`)}
                </TabsTrigger>
              ))}
            </TabsList>

            <TabsContent value="today">
              <Loaded query={now}>{(data) => <TodaySection data={data} today={today} />}</Loaded>
            </TabsContent>
            <TabsContent value="outlook">
              <Loaded query={outlook}>{(data) => <OutlookSection data={data} />}</Loaded>
            </TabsContent>
            <TabsContent value="period" className="flex flex-col gap-4">
              <div className="lg:self-start">
                <PeriodPicker period={period} today={today} onChange={setPeriod} />
              </div>
              <Loaded query={overview}>
                {(data) => (
                  <div
                    aria-busy={overview.isPlaceholderData}
                    className={cn("transition-opacity", overview.isPlaceholderData && "opacity-60")}
                  >
                    <PeriodSection data={data} period={period} />
                  </div>
                )}
              </Loaded>
            </TabsContent>
            <TabsContent value="cards">
              <Loaded query={outlook}>{(data) => <CardsSection data={data} />}</Loaded>
            </TabsContent>
          </Tabs>
        )}
      </div>
    </div>
  );
}

function Loaded<T>({
  query,
  children,
}: {
  query: { data: T | undefined; isError: boolean; refetch: () => unknown };
  children: (data: T) => ReactNode;
}) {
  const t = useTranslations("Analytics");
  if (query.data !== undefined && !query.isError) return children(query.data);
  if (query.isError) {
    return (
      <StateBlock kind="error" action={{ label: t("retry"), onClick: () => query.refetch() }} />
    );
  }
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Skeleton className="h-72 rounded-2xl" />
      <Skeleton className="h-72 rounded-2xl" />
    </div>
  );
}
