import { and, eq, isNull, sql } from "drizzle-orm";

import type { Database } from "@/db/client";
import { notificationCaptures, transactions } from "@/db/schema";
import { isPaymentPageParser } from "@/lib/capture-source";
import { normalizeMerchantName } from "@/lib/merchant";
import type { createNotificationCaptureConfirmation } from "@/services/notification-capture-service/confirmation";
import { autoPostFieldForPlatform } from "@/services/notification-capture-service/platforms";
import {
  duplicateColumns,
  getCaptureRow,
  parseFacts,
  type DeduplicateCapture,
} from "@/services/notification-capture-service/projection";
import type { NotificationCaptureSettings } from "@/services/notification-capture-service/settings";

// 同一规范商户累计 5 笔未修正、未作废的自动入账后视为可信商户，
// 可信商户的自动入账上限放宽到 autoPostTrustedMaxAmountMinor。
const TRUSTED_MERCHANT_MIN_AUTO_POSTS = 5;

type ConfirmParsedOn = ReturnType<
  typeof createNotificationCaptureConfirmation
>["confirmParsedOn"];

export function createNotificationCaptureAutomation(
  database: Database,
  confirmParsedOn: ConfirmParsedOn,
  deduplicate: DeduplicateCapture,
) {
  // 可信商户：同一规范商户已有足够数量未修正（revisionNumber 保持 1）、
  // 未作废的自动入账交易时，自动入账上限放宽到可信上限。
  function isTrustedMerchant(userId: string, merchantName: string | null) {
    const normalized = normalizeMerchantName(merchantName);
    if (!normalized) return false;
    const rows = database
      .select({ id: transactions.id })
      .from(notificationCaptures)
      .innerJoin(
        transactions,
        eq(notificationCaptures.resultTransactionId, transactions.id),
      )
      .where(
        and(
          eq(notificationCaptures.userId, userId),
          eq(notificationCaptures.resultCode, "AUTO_POSTED"),
          eq(transactions.revisionNumber, 1),
          isNull(transactions.voidedAt),
          eq(sql`normalize_merchant(${transactions.merchantName})`, normalized),
        ),
      )
      .limit(TRUSTED_MERCHANT_MIN_AUTO_POSTS)
      .all();
    return rows.length === TRUSTED_MERCHANT_MIN_AUTO_POSTS;
  }

  // 通知自动入账授权：该平台已授权时，确定重复的候选在接收时直接关联既有
  // 正式交易（结果码 AUTO_SKIPPED_DUPLICATE）；候选唯一且金额不超过上限
  // （可信商户放宽到可信上限）时直接确认入账（结果码 AUTO_POSTED）。
  // 疑似重复、超限、未授权平台以及用户已经改过的候选保持人工审核。
  function finalizeAutomation(
    userId: string,
    captureId: string,
    settings: NotificationCaptureSettings,
    version: number,
  ) {
    const capture = getCaptureRow(database, userId, captureId);
    if (
      !capture ||
      capture.status !== "reviewing" ||
      capture.confirmationVersion !== version
    ) {
      return;
    }
    const notificationField = autoPostFieldForPlatform[capture.platform];
    if (
      isPaymentPageParser(capture.parserId)
        ? !settings.autoPostPaymentPages
        : !notificationField || !settings[notificationField]
    ) {
      return;
    }

    const facts = parseFacts(capture.normalizedData);
    const duplicate = deduplicate(userId, capture.platform, facts);
    if (duplicate.status === "duplicate") {
      confirmParsedOn(database, userId, captureId, {
        decision: "post",
        version,
        linkTransactionId: duplicate.transactionId,
      }, "automatic");
      return;
    }

    if (duplicate.status === "possible_duplicate") {
      const columns = duplicateColumns(duplicate);
      if (columns.duplicateAssessmentDigest !== capture.duplicateAssessmentDigest) {
        database
          .update(notificationCaptures)
          .set({
            ...columns,
            decision: "pending",
            confirmationVersion: capture.confirmationVersion + 1,
            updatedAt: new Date().toISOString(),
          })
          .where(
            and(
              eq(notificationCaptures.id, captureId),
              eq(notificationCaptures.userId, userId),
              eq(notificationCaptures.status, "reviewing"),
              eq(notificationCaptures.confirmationVersion, version),
            ),
          )
          .run();
      }
      return;
    }

    const withinStandard = facts.amountMinor <= settings.autoPostMaxAmountMinor;
    const withinTrusted = facts.amountMinor <= settings.autoPostTrustedMaxAmountMinor;
    const authorized = withinStandard === withinTrusted
      ? withinStandard
      : isTrustedMerchant(userId, facts.merchantName) ? withinTrusted : withinStandard;
    if (!authorized) return;
    confirmParsedOn(database, userId, captureId, { decision: "post", version }, "automatic");
  }

  return { finalizeAutomation };
}
