import { Badge } from "@/components/ui/badge";
import type { ContentUxStatusView } from "@/lib/content/status";
import { cn } from "@/lib/utils";

const TONE_VARIANT = {
  neutral: "secondary",
  progress: "default",
  success: "success",
  danger: "danger",
  warning: "outline",
} as const;

type WorkspaceStatusBadgeProps = {
  view: ContentUxStatusView;
  className?: string;
};

export function WorkspaceStatusBadge({
  view,
  className,
}: WorkspaceStatusBadgeProps) {
  return (
    <Badge
      variant={TONE_VARIANT[view.tone]}
      title={view.description}
      className={cn(
        "whitespace-nowrap",
        view.tone === "warning" &&
          "border-tbc-amber/50 bg-tbc-amber-light text-amber-900 dark:border-tbc-amber/40 dark:bg-tbc-amber/10 dark:text-tbc-amber",
        className
      )}
    >
      {view.label}
    </Badge>
  );
}
