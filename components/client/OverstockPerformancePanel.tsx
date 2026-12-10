"use client";

import { AlertCircle, BarChart3, Info, TrendingDown, TrendingUp } from "lucide-react";

import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { OverstockPerformanceReport } from "@/lib/overstock/performance";
import { cn } from "@/lib/utils";

type Props = {
  report: OverstockPerformanceReport;
};

function formatDelta(val: number | null, suffix = ""): string {
  if (val == null || !Number.isFinite(val)) return "—";
  const sign = val > 0 ? "+" : "";
  return `${sign}${val.toFixed(1)}${suffix}`;
}

function formatJmd(val: number | null): string {
  if (val == null || !Number.isFinite(val)) return "—";
  return `J$${Math.round(val).toLocaleString()}`;
}

export function OverstockPerformancePanel({ report }: Props) {
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-4 dark:border-sky-900/50 dark:bg-sky-950/20">
        <div className="flex items-start gap-3">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
          <div className="space-y-1 text-xs text-sky-950 dark:text-sky-100">
            <p className="font-semibold">
              Observed Movement Only (Read-Only Inventory &amp; Campaign Reporting)
            </p>
            <p className="text-sky-900/80 dark:text-sky-200/80">
              {report.disclaimer}
            </p>
            <p className="text-[11px] text-sky-900/70 dark:text-sky-200/70">
              Measurement window: {report.windowDays} days pre-publication vs{" "}
              {report.windowDays} days post-publication · Generated{" "}
              {new Intl.DateTimeFormat("en-US", {
                month: "short",
                day: "numeric",
                year: "numeric",
                hour: "numeric",
                minute: "2-digit",
                timeZone: "America/Jamaica",
              }).format(new Date(report.generatedAt))}
            </p>
          </div>
        </div>
      </div>

      {/* Summary strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card className="border-[#E5E7EB] bg-white p-4 dark:border-[#2a2a2a] dark:bg-[#161616]">
          <p className="text-xs font-medium text-[#6b7280] dark:text-slate-400">
            Products Marketed
          </p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-[#111111] dark:text-white">
            {report.totals.distinctSkus}
          </p>
          <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
            {report.totals.publishedPosts} published / {report.totals.marketedPosts} concepts
          </p>
        </Card>
        <Card className="border-[#E5E7EB] bg-white p-4 dark:border-[#2a2a2a] dark:bg-[#161616]">
          <p className="text-xs font-medium text-[#6b7280] dark:text-slate-400">
            Total Impressions
          </p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-[#111111] dark:text-white">
            {report.totals.totalImpressions.toLocaleString()}
          </p>
        </Card>
        <Card className="border-[#E5E7EB] bg-white p-4 dark:border-[#2a2a2a] dark:bg-[#161616]">
          <p className="text-xs font-medium text-[#6b7280] dark:text-slate-400">
            Total Engagement
          </p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-[#111111] dark:text-white">
            {report.totals.totalEngagement.toLocaleString()}
          </p>
        </Card>
        <Card className="border-[#E5E7EB] bg-white p-4 dark:border-[#2a2a2a] dark:bg-[#161616]">
          <p className="text-xs font-medium text-[#6b7280] dark:text-slate-400">
            Total Clicks
          </p>
          <p className="mt-1 text-2xl font-semibold tabular-nums text-[#111111] dark:text-white">
            {report.totals.totalClicks.toLocaleString()}
          </p>
        </Card>
      </div>

      {report.rows.length === 0 ? (
        <Card className="border-[#E5E7EB] bg-white px-6 py-12 text-center dark:border-[#2a2a2a] dark:bg-[#161616]">
          <BarChart3 className="mx-auto mb-3 h-8 w-8 text-[#9ca3af]" />
          <p className="text-sm font-medium text-[#111111] dark:text-white">
            No overstock campaign performance records yet
          </p>
          <p className="mx-auto mt-1 max-w-md text-xs text-[#6b7280] dark:text-slate-400">
            Once overstock concepts are generated and published, this view
            compares baseline recommendation snapshots against subsequent
            available stock, sales velocity, months of cover, and post
            engagement.
          </p>
        </Card>
      ) : (
        <Card className="overflow-hidden border-[#E5E7EB] bg-white dark:border-[#2a2a2a] dark:bg-[#161616]">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="border-[#E5E7EB] dark:border-[#2a2a2a]">
                  <TableHead>SKU / Product</TableHead>
                  <TableHead>Published</TableHead>
                  <TableHead className="text-right">Impr / Eng / Clicks</TableHead>
                  <TableHead className="text-right">Avail Stock (Base → Now)</TableHead>
                  <TableHead className="text-right">Sales ({report.windowDays}d Pre → Post)</TableHead>
                  <TableHead className="text-right">Velocity Δ</TableHead>
                  <TableHead className="text-right">MoC Δ</TableHead>
                  <TableHead className="text-right">Excess Value Δ</TableHead>
                  <TableHead>Notes</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {report.rows.map((row) => (
                  <TableRow
                    key={row.postId}
                    className="border-[#E5E7EB] dark:border-[#2a2a2a]"
                  >
                    <TableCell>
                      <div className="font-mono text-xs font-semibold text-[#111111] dark:text-white">
                        {row.sku}
                      </div>
                      <div className="max-w-[200px] truncate text-xs text-[#6b7280] dark:text-slate-400">
                        {row.productName}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs tabular-nums text-[#6b7280] dark:text-slate-400">
                      {row.publishedAt
                        ? new Intl.DateTimeFormat("en-US", {
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                            timeZone: "America/Jamaica",
                          }).format(new Date(row.publishedAt))
                        : "Not published"}
                    </TableCell>
                    <TableCell className="text-right text-xs tabular-nums">
                      {(row.impressions ?? 0).toLocaleString()} /{" "}
                      {(row.engagement ?? 0).toLocaleString()} /{" "}
                      {(row.clicks ?? 0).toLocaleString()}
                    </TableCell>
                    <TableCell className="text-right text-xs tabular-nums">
                      {row.baselineAvailableQty ?? "—"} →{" "}
                      {row.currentAvailableQty ?? "—"}
                    </TableCell>
                    <TableCell className="text-right text-xs tabular-nums">
                      {row.salesUnitsBefore != null
                        ? Math.round(row.salesUnitsBefore)
                        : "—"}{" "}
                      →{" "}
                      {row.salesUnitsAfter != null
                        ? Math.round(row.salesUnitsAfter)
                        : "—"}
                    </TableCell>
                    <TableCell className="text-right text-xs font-medium tabular-nums">
                      <span
                        className={cn(
                          "inline-flex items-center gap-0.5",
                          (row.velocityDeltaPct ?? 0) > 0
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-[#6b7280] dark:text-slate-400"
                        )}
                      >
                        {(row.velocityDeltaPct ?? 0) > 0 ? (
                          <TrendingUp className="h-3 w-3" />
                        ) : null}
                        {formatDelta(row.velocityDeltaPct, "%")}
                      </span>
                    </TableCell>
                    <TableCell className="text-right text-xs font-medium tabular-nums">
                      <span
                        className={cn(
                          "inline-flex items-center gap-0.5",
                          (row.monthsOfCoverDelta ?? 0) < 0
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-[#6b7280] dark:text-slate-400"
                        )}
                      >
                        {(row.monthsOfCoverDelta ?? 0) < 0 ? (
                          <TrendingDown className="h-3 w-3" />
                        ) : null}
                        {formatDelta(row.monthsOfCoverDelta, " mo")}
                      </span>
                    </TableCell>
                    <TableCell className="text-right text-xs tabular-nums">
                      {formatJmd(row.excessValueDeltaJmd)}
                    </TableCell>
                    <TableCell className="max-w-[240px] text-[11px] text-[#6b7280] dark:text-slate-400">
                      {row.replenishmentOrTransferDetected ? (
                        <span className="mb-1 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-300">
                          <AlertCircle className="h-3 w-3" />
                          Replenishment / transfer detected
                        </span>
                      ) : null}
                      <p>{row.movementNote}</p>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Card>
      )}
    </div>
  );
}
