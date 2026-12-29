"use client";

import { CalendarDays, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { useLocale, useT } from "@/components/i18n/i18n-provider";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, type SelectOption } from "@/components/ui/select";
import { ApiRequestError, requestApi } from "@/lib/client-api";
import { localeTag } from "@/lib/i18n/locale";
import { decimalToMinor, formatMoney, minorToDecimal } from "@/lib/money";
import type { RecurringList } from "@/services/recurring-expense-service";

type Rule = RecurringList["rules"][number];
type Pending = RecurringList["pending"][number];
type Props = { data: RecurringList; today: string; timezone: string; categories: SelectOption[] };
type Save = (path: string, method: string, body: object) => void;

function AmountAndCategory({ item, categories, required }: {
  item: Rule | Pending | null; categories: SelectOption[]; required: boolean;
}) {
  const t = useT();
  const [invalid, setInvalid] = useState(false);
  return <>
    <label className="grid min-w-0 gap-2">
      {t("Amount (CNY)", "金额（元）")}
      <Input name="amount" type="text" inputMode="decimal" pattern="(?!0+(\.0{1,2})?$)[0-9]{1,13}(\.[0-9]{1,2})?"
        aria-invalid={invalid} onInvalid={() => setInvalid(true)} onInput={() => setInvalid(false)}
        required={required} defaultValue={item?.amountMinor ? minorToDecimal(item.amountMinor) : ""}
        placeholder={required ? "0.00" : t("Leave blank if it varies", "金额不固定可留空")} />
      {invalid && <span role="alert" className="text-xs text-danger">
        {t("Enter a positive amount like 0.50, with up to two decimal places.", "请输入大于零的金额，最多两位小数，例如 0.50。")}
      </span>}
    </label>
    <div className="grid min-w-0 gap-2">
      {t("Category", "分类")}
      <Select name="categoryId" aria-label={t("Category", "分类")} defaultValue={item?.categoryId ?? ""}
        options={[{ value: "", label: t("Uncategorized", "未分类") }, ...categories]} />
    </div>
  </>;
}

function RuleDialog({ rule, today, categories, save, close, busy, error }: Pick<Props, "today" | "categories"> & {
  rule: Rule | null; save: Save; close: () => void; busy: boolean; error: string;
}) {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const [cadence, setCadence] = useState<string>(rule?.cadence ?? "monthly");
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} onCancel={close} aria-labelledby="rule-title"
      className="fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%-2rem)] max-w-xl rounded-[28px] bg-surface p-5 text-foreground backdrop:bg-slate-950/55 sm:p-7">
      <form className="space-y-4 text-sm font-bold" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const amount = String(form.get("amount"));
        save(rule ? "/" + rule.id : "", rule ? "PATCH" : "POST", {
          version: rule?.version, name: form.get("name"), merchantName: String(form.get("merchantName")).trim() || null,
          amountMinor: amount ? decimalToMinor(amount) : null, categoryId: form.get("categoryId") || null,
          cadence, dayOfMonth: Number(form.get("day")), monthOfYear: cadence === "yearly" ? Number(form.get("month")) : null,
        });
      }}>
        <h2 id="rule-title" className="text-xl font-black">{rule ? t("Edit fixed expense", "编辑固定支出") : t("Add fixed expense", "新增固定支出")}</h2>
        <label className="grid gap-2">{t("Name", "名称")}<Input name="name" required maxLength={120} defaultValue={rule?.name} /></label>
        <label className="grid gap-2">{t("Payee", "收款方")}<Input name="merchantName" maxLength={120} defaultValue={rule?.merchantName ?? ""} /></label>
        <p className="text-xs font-medium text-muted">{t("A single payment within 3 days links automatically if the amount and payee both match.", "到期日前后 3 天内，同金额支出只有一笔且收款方一致时自动关联。")}</p>
        <div className="grid gap-4 sm:grid-cols-2"><AmountAndCategory item={rule} categories={categories} required={false} /></div>
        <div className="flex flex-wrap gap-3">
          <div className="grid min-w-36 flex-1 gap-2">{t("Repeat", "周期")}
            <Select aria-label={t("Repeat", "周期")} value={cadence} onValueChange={setCadence}
              options={[{ value: "monthly", label: t("Monthly", "每月") }, { value: "yearly", label: t("Yearly", "每年") }]} />
          </div>
          {cadence === "yearly" && <label className="grid w-20 gap-2">{t("Month", "月份")}
            <Input type="number" required name="month" min="1" max="12" defaultValue={rule?.monthOfYear ?? Number(today.slice(5, 7))} />
          </label>}
          <label className="grid w-20 gap-2">{t("Day", "日期")}
            <Input type="number" required name="day" min="1" max="31" defaultValue={rule?.dayOfMonth ?? Number(today.slice(-2))} />
          </label>
        </div>
        <p className="text-xs font-medium text-muted">{t("Shorter months use the last day of the month.", "当月没有这一天时，按月末计算。")}</p>
        {error && <p role="alert" className="text-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>{t("Cancel", "取消")}</Button>
          <Button type="submit" disabled={busy}>{t("Save", "保存")}</Button>
        </div>
      </form>
    </dialog>
  );
}

export function FixedExpenses({ data, today, timezone, categories }: Props) {
  const t = useT();
  const locale = localeTag(useLocale());
  const router = useRouter();
  const [editing, setEditing] = useState<Rule | null | undefined>();
  const [error, setError] = useState("");
  const [busy, startTransition] = useTransition();
  const money = (amount: number) => formatMoney(amount, "CNY", locale);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: timezone });
  const save: Save = (path, method, json) => {
    setError("");
    startTransition(async () => {
      try {
        await requestApi("/api/recurring-expenses" + path, { method, json, fallbackError: t("Try again later", "请稍后重试") });
        setEditing(undefined);
        router.refresh();
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 409) {
          setEditing(undefined);
          router.refresh();
        }
        setError(err instanceof Error ? err.message : t("Try again later", "请稍后重试"));
      }
    });
  };
  const edit = (rule: Rule | null) => { setError(""); setEditing(rule); };
  const action = (item: { id: string; version: number }, name: string, fields = {}) =>
    save("/occurrences/" + item.id, "POST", { version: item.version, action: name, ...fields });
  const status = { posted: t("Posted", "已入账"), linked: t("Linked", "已关联"), auto_linked: t("Auto-linked", "已自动关联"), skipped: t("Skipped", "已跳过"), pending: t("Pending", "待确认") };
  const period = (item: Rule["settled"][number]) => (
    <div key={item.id} className="flex flex-wrap items-center gap-2 text-xs font-bold">
      {item.dueDate} · {status[item.status]}
      {item.transactionVoided && <span className="text-danger">{t("Transaction deleted", "账目已删除")}</span>}
      {item.status !== "posted" && <Button size="sm" variant="ghost" disabled={busy}
        onClick={() => action(item, "reopen")}>{t("Undo", "撤销")}</Button>}
    </div>
  );
  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title={t("Fixed expenses", "固定支出")} description={t("Review each payment when it’s due, or link it to your ledger.", "到期后确认入账，或关联账本中已有的交易。")}
        action={<Button onClick={() => edit(null)}><Plus className="size-4" />{t("Add fixed expense", "新增固定支出")}</Button>} />
      {editing !== undefined && <RuleDialog rule={editing} today={today} categories={categories} busy={busy}
        error={error} save={save} close={() => { setEditing(undefined); setError(""); }} />}
      {error && editing === undefined && <p role="alert" className="rounded-2xl bg-tint-berry p-4 text-sm font-bold text-danger">{error}</p>}
      <section className="space-y-3">
        <h2 className="font-black">{t("Awaiting confirmation", "待确认")} · {data.pendingCount}</h2>
        {!data.pendingCount && <Card className="bg-tint-leaf p-5 text-sm font-bold">{t("Nothing due today", "暂无待确认支出")}</Card>}
        {data.pending.map((item) => (
          <Card key={item.id + item.version} className="space-y-4 p-5">
            <div className="flex items-center gap-3">
              <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-tint-amber"><CalendarDays className="size-5" /></span>
              <div className="min-w-0"><h3 className="break-words font-black">{item.name}</h3>
                <p className="break-words text-xs font-semibold text-muted">{t("Due", "到期日")} {item.dueDate}{item.merchantName && " · " + item.merchantName}</p>
              </div>
            </div>
            {item.matches.map((match) => (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-tint-sky p-3" key={match.id}>
                <div className="min-w-0 text-sm font-bold"><p className="break-words">{match.merchantName || match.description || t("Payment", "付款")} · {money(match.amountMinor)}</p>
                  <p className="text-xs text-muted">{date.format(new Date(match.transactionTime))}</p></div>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => action(item, "link", { transactionId: match.id })}>{t("This one", "就是这笔")}</Button>
              </div>
            ))}
            <form className="space-y-4" onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              action(item, "post", { amount: form.get("amount"), date: form.get("date"), categoryId: form.get("categoryId") || null,
                acknowledgedTransactionIds: item.matches.map((match) => match.id) });
            }}>
              <div className="grid gap-3 text-sm font-bold sm:grid-cols-3">
                <AmountAndCategory item={item} categories={categories} required />
                <label className="grid min-w-0 gap-2">{t("Date", "日期")}<Input type="date" name="date" required max={today} defaultValue={item.dueDate} /></label>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => action(item, "skip")}>{t("Skip this time", "跳过本次")}</Button>
                <Button type="submit" size="sm" disabled={busy}>{item.matches.length ? t("Record separately", "另记一笔") : t("Confirm and post", "确认入账")}</Button>
              </div>
            </form>
          </Card>
        ))}
      </section>
      <section className="space-y-3">
        <h2 className="font-black">{t("Expense list", "支出清单")} · {data.rules.length}</h2>
        <Card className="divide-y divide-divider">
          {!data.rules.length && <p className="p-5 text-sm font-semibold text-muted">{t("Add rent, memberships or utilities to get started.", "可以先添加房租、会员费或水电费。")}</p>}
          {data.rules.map((rule) => {
            const [last, ...earlier] = rule.settled;
            return <div key={rule.id} className="flex flex-wrap items-center justify-between gap-3 p-5">
              <div className="min-w-0 space-y-1">
                <h3 className="break-words font-black">{rule.name} · {rule.amountMinor ? money(rule.amountMinor) : t("Varies", "金额不定")}</h3>
                <p className="text-sm font-semibold text-muted">{rule.cadence === "monthly" ? t("Monthly", "每月") : t("Yearly", "每年")} · {rule.pausedAt ? t("Paused", "已暂停") : t("Next due", "下次到期") + " " + rule.nextDueDate}</p>
                {last && period(last)}
                {earlier.length > 0 && <details className="space-y-2 text-xs font-bold">
                  <summary className="cursor-pointer py-2 text-muted">{t("Earlier periods", "更早的记录")}</summary>
                  {earlier.map(period)}
                </details>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={() => edit(rule)}>{t("Edit", "编辑")}</Button>
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => save("/" + rule.id, "PATCH", { version: rule.version, paused: !rule.pausedAt })}>{rule.pausedAt ? t("Resume", "恢复") : t("Pause", "暂停")}</Button>
                <Button size="sm" variant="danger" disabled={busy} onClick={() => {
                  if (window.confirm(t("Delete this expense and its pending entries? Posted transactions will stay.", "删除这项固定支出和待确认记录？已入账的交易会保留。"))) save("/" + rule.id, "DELETE", { version: rule.version });
                }}>{t("Delete", "删除")}</Button>
              </div>
            </div>;
          })}
        </Card>
      </section>
    </div>
  );
}
