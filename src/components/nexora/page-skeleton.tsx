"use client";

import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "./language-provider";
import { PageContainer } from "./page-container";

export function PageSkeleton() {
  const t = useT();
  return (
    <PageContainer>
      <span className="sr-only" role="status">
        {t("common.loading")}
      </span>
      <Skeleton className="h-5 w-72 max-w-full" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-36 rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-72 rounded-2xl" />
    </PageContainer>
  );
}

/**
 * For screens that are a list or a report: a heading, a filter row and table rows, so the page does not jump when the
 * data arrives. `stats` adds a row of figure cards above the table (reports). Other screens use PageSkeleton.
 */
export function ListSkeleton({ stats = false }: { stats?: boolean }) {
  const t = useT();
  return (
    <PageContainer>
      <span className="sr-only" role="status">
        {t("common.loading")}
      </span>
      <Skeleton className="h-5 w-72 max-w-full" />
      {stats ? (
        <div className="grid gap-4 sm:grid-cols-3">
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-24 rounded-2xl" />
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Skeleton className="h-11 w-full max-w-sm rounded-lg" />
        <Skeleton className="h-11 w-28 rounded-lg" />
      </div>
      <div className="flex flex-col gap-2 rounded-2xl border border-border p-3">
        {Array.from({ length: 7 }, (_, index) => (
          <Skeleton key={index} className="h-12 rounded-lg" />
        ))}
      </div>
    </PageContainer>
  );
}
