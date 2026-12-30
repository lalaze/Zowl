"use client";

import { AlertTriangle, LoaderCircle, SkipForward, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useState,
  type ReactNode,
  type Ref,
} from "react";

import { Owl } from "@/components/brand/owl";
import { useT } from "@/components/i18n/i18n-provider";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import {
  ImportItemEditor,
  type CategoryOption,
  type ReviewItem,
} from "./import-item-editor";
import { patchImportItem } from "./import-review-api";

export function useImportReviewDialog(
  batchId: string,
  param: string,
  item: ReviewItem | null,
  decisionFallback: string,
) {
  const t = useT();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [editing, setEditing] = useState(false);
  const [editorSession, setEditorSession] = useState(0);
  const [pendingDecision, setPendingDecision] = useState<
    "skip" | "import_anyway" | null
  >(null);
  const [error, setError] = useState<string | null>(null);

  const close = useCallback(() => {
    const nextParams = new URLSearchParams(searchParams.toString());
    nextParams.delete(param);
    const query = nextParams.toString();
    router.replace(
      `/imports/files/${batchId}/review${query ? `?${query}` : ""}`,
    );
  }, [batchId, param, router, searchParams]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [close]);

  async function decide(decision: "skip" | "import_anyway") {
    if (!item) return;
    setPendingDecision(decision);
    setError(null);
    const result = await patchImportItem(
      batchId,
      item.id,
      { action: "decision", decision },
      {
        fallback: decisionFallback,
        network: t(
          "Network connection failed. Try again later",
          "网络连接失败，请稍后重试",
        ),
      },
    );
    if (result.ok) router.refresh();
    else setError(result.error);
    setPendingDecision(null);
  }

  function startEditing() {
    setEditorSession((session) => session + 1);
    setEditing(true);
  }

  return {
    batchId,
    close,
    decide,
    editing,
    editorSession,
    error,
    pendingDecision,
    startEditing,
    stopEditing: () => setEditing(false),
  };
}

export function ImportReviewComplete({
  className,
  message,
  onClose,
}: {
  className: string;
  message: string;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <div
      className={cn("grid place-items-center px-6 py-12 text-center", className)}
    >
      <div>
        <Owl className="mx-auto w-20" />
        <p className="mt-4 font-black text-foreground">{message}</p>
        <Button type="button" className="mt-5" onClick={onClose}>
          {t("Back to transaction review", "返回交易核对")}
        </Button>
      </div>
    </div>
  );
}

/** The item editor and the action row trade places; the hidden one stays mounted but inert. */
export function ImportReviewActions({
  review,
  item,
  categories,
  editorRef,
  errorClassName,
  className,
  children,
}: {
  review: ReturnType<typeof useImportReviewDialog>;
  item: ReviewItem;
  categories: CategoryOption[];
  editorRef?: Ref<HTMLDivElement>;
  errorClassName: string;
  className?: string;
  children: ReactNode;
}) {
  const t = useT();
  const { editing, error, pendingDecision } = review;
  const skipping = pendingDecision === "skip";
  const voidedBefore = item.warnings.find((warning) => warning.code === "VOIDED_BEFORE");
  const shown = "grid-rows-[1fr] opacity-100";
  const hidden = "pointer-events-none grid-rows-[0fr] opacity-0";

  return (
    <>
      {voidedBefore ? (
        <p className="mt-4 flex items-start gap-1.5 text-sm font-semibold text-amber-700 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          {voidedBefore.message}
        </p>
      ) : null}

      <div
        ref={editorRef}
        aria-hidden={!editing}
        inert={!editing}
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-[360ms] ease-in-out motion-reduce:transition-none",
          editing ? shown : hidden,
        )}
      >
        <div
          className={cn(
            "min-h-0 overflow-hidden transition-transform duration-[360ms] ease-in-out motion-reduce:transition-none",
            editing ? "translate-y-0" : "translate-y-3",
          )}
        >
          <ImportItemEditor
            key={`${item.id}-${review.editorSession}`}
            batchId={review.batchId}
            item={item}
            categories={categories}
            onClose={review.stopEditing}
          />
        </div>
      </div>

      {error ? <p className={cn("mt-4 text-sm", errorClassName)}>{error}</p> : null}

      <div
        aria-hidden={editing}
        inert={editing}
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-[240ms] ease-in-out motion-reduce:transition-none",
          className,
          editing ? hidden : shown,
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="flex flex-col-reverse gap-2 pt-6 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="secondary"
              disabled={pendingDecision !== null}
              onClick={() => review.decide("skip")}
            >
              {skipping ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <SkipForward className="size-4" />
              )}
              {skipping
                ? t("Skipping…", "正在跳过…")
                : t("Skip this item", "跳过此笔")}
            </Button>
            {children}
          </div>
        </div>
      </div>
    </>
  );
}

export function ImportReviewDialogShell({
  backdropLabel,
  titleId,
  descriptionId,
  badge,
  subtitle,
  title,
  description,
  onClose,
  children,
}: {
  backdropLabel: string;
  titleId: string;
  descriptionId: string;
  badge: ReactNode;
  subtitle: string;
  title: string;
  description: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const t = useT();

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center p-0 sm:items-center sm:p-6">
      <button
        type="button"
        aria-label={backdropLabel}
        className="absolute inset-0 bg-slate-950/55"
        onClick={onClose}
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[24px] border-2 border-divider bg-surface sm:max-w-3xl sm:rounded-[24px]"
      >
        <div className="z-10 flex shrink-0 items-start justify-between gap-4 border-b-2 border-divider bg-surface px-5 py-4 sm:px-6">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              {badge}
              <span className="text-xs font-semibold text-subtle">
                {subtitle}
              </span>
            </div>
            <h2
              id={titleId}
              className="mt-2 text-xl font-black text-foreground"
            >
              {title}
            </h2>
            <p
              id={descriptionId}
              className="mt-1 text-sm font-medium text-muted"
            >
              {description}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("Close", "关闭")}
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-smooth">
          {children}
        </div>
      </section>
    </div>
  );
}
