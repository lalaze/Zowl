import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  createSession: vi.fn(),
  issueBearerSession: vi.fn(),
  clearSession: vi.fn(),
  locale: "en" as "en" | "zh",
}));

vi.mock("@/lib/auth/session", () => mocks);
vi.mock("@/lib/i18n/server", () => ({ getLocale: async () => mocks.locale }));

import { AccountManagementError, accountManagementService } from "@/services/account-management-service";
import {
  aiCategorizationSettingsService,
  historicalAiReclassificationService,
} from "@/services/ai-categorization-service";
import { AiCategorizationError } from "@/services/ai-categorization-service/error";
import { authService } from "@/services/auth-service";
import { CategoryManagementError, categoryManagementService } from "@/services/category-management-service";
import { AccountSettingsError, accountSettingsService } from "@/services/category-management-service/account-settings";
import { fileStorageService } from "@/services/file-storage-service";
import { FileStorageError } from "@/services/file-storage-service/error";
import { importService } from "@/services/import-service";
import { ImportServiceError } from "@/services/import-service/error";
import { ledgerTransactionService } from "@/services/ledger-transaction";
import { transactionAmendmentAdapter } from "@/services/ledger-transaction/amendment-adapter";
import { LedgerTransactionError } from "@/services/ledger-transaction/error";
import { manualPostingAdapter } from "@/services/ledger-transaction/manual-adapter";
import { notificationCaptureService } from "@/services/notification-capture-service";
import { NotificationCaptureServiceError } from "@/services/notification-capture-service/error";
import { ReceiptRecognitionError } from "@/services/receipt-recognition-service/error";
import { RecurringExpenseError, recurringExpenseService } from "@/services/recurring-expense-service";
import { screenshotRecognitionService } from "@/services/screenshot-recognition-service";
import { ScreenshotRecognitionServiceError } from "@/services/screenshot-recognition-service/error";
import { SetupServiceError, setupService } from "@/services/setup-service";
import { StatisticsInputError, statisticsService } from "@/services/statistics-service";
import { transactionService } from "@/services/transaction-service";

import * as adminAccounts from "./admin/accounts/route";
import * as adminPassword from "./admin/accounts/[id]/password/route";
import * as adminStatus from "./admin/accounts/[id]/status/route";
import * as login from "./auth/login/route";
import * as logout from "./auth/logout/route";
import * as session from "./auth/session/route";
import * as token from "./auth/token/route";
import * as capture from "./captures/notifications/[captureId]/route";
import * as captureConfirm from "./captures/notifications/[captureId]/confirm/route";
import * as captureQuickConfirm from "./captures/notifications/[captureId]/quick-confirm/route";
import * as captureConfirmMany from "./captures/notifications/confirm/route";
import * as captures from "./captures/notifications/route";
import * as captureSettings from "./captures/settings/route";
import * as reclassifyApply from "./categories/ai-reclassification/apply/route";
import * as reclassifyPreview from "./categories/ai-reclassification/preview/route";
import * as category from "./categories/[id]/route";
import * as categoryReorder from "./categories/reorder/route";
import * as categories from "./categories/route";
import * as merchantRule from "./categories/rules/[id]/route";
import * as merchantRules from "./categories/rules/route";
import * as file from "./files/[id]/route";
import * as importClassify from "./imports/files/[batchId]/ai-classify/route";
import * as importConfirm from "./imports/files/[batchId]/confirm/route";
import * as importItem from "./imports/files/[batchId]/items/[itemId]/route";
import * as importMapping from "./imports/files/[batchId]/mapping/route";
import * as importResult from "./imports/files/[batchId]/result/route";
import * as importBatch from "./imports/files/[batchId]/route";
import * as importFiles from "./imports/files/route";
import * as screenshotClassify from "./imports/screenshots/[jobId]/ai-classify/route";
import * as screenshotConfirm from "./imports/screenshots/[jobId]/confirm/route";
import * as screenshotItem from "./imports/screenshots/[jobId]/items/[itemId]/route";
import * as screenshotJob from "./imports/screenshots/[jobId]/route";
import * as screenshotProvider from "./imports/screenshots/provider/route";
import * as screenshots from "./imports/screenshots/route";
import * as recurringRule from "./recurring-expenses/[id]/route";
import * as recurringOccurrence from "./recurring-expenses/occurrences/[id]/route";
import * as recurring from "./recurring-expenses/route";
import * as aiSettings from "./settings/ai-categorization/route";
import * as aiSettingsTest from "./settings/ai-categorization/test/route";
import * as storedFile from "./settings/files/[id]/route";
import * as storedFiles from "./settings/files/route";
import * as profile from "./settings/profile/route";
import * as setupAdmin from "./setup/admin/route";
import * as statistics from "./statistics/overview/route";
import * as bulkDelete from "./transactions/bulk-delete/route";
import * as transaction from "./transactions/[id]/route";
import * as transactions from "./transactions/route";

type RouteFunction = (
  request: Request,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

type Row = {
  route: string;
  /** Next hands every route a request and a context, whether it declares them or not. */
  run: unknown;
  service: [object: object, method: string];
  /** Resolves after a tick, so a missing `await` surfaces as an escaped rejection. */
  async?: true;
  params?: Record<string, string>;
  body?: unknown;
  /** Status and data of the success response; data defaults to what the service returned. */
  status?: number;
  returns?: unknown;
  data?: unknown;
  /** Server copy in the data reaches a Chinese client translated. */
  localized?: true;
  admin?: true;
  /** A request the route itself rejects with 422 before the service runs. */
  invalid?: { body?: unknown; params?: Record<string, string>; query?: string };
  /** What a ZodError from the service becomes, where the service can raise one. */
  zod?: 422 | 500;
  error?: Error;
  answer?: { status: number; code: string; headers?: Record<string, string>; occurrence?: unknown };
  /** "throws": the route leaves unexpected errors to Next, which logs them. */
  unexpected: "answers 500" | "throws";
  signInMessage?: string;
};

const id = "11111111-1111-4111-8111-111111111111";
const revision = "22222222-2222-4222-8222-222222222222";
const message = "Identical transaction to an earlier screenshot in this batch";
const translated = "与本批次前面截图中的交易完全相同";
const copy = { warnings: [message] };

const failed = "Something specific happened";
const ledger = new LedgerTransactionError("LEDGER", failed, 409);
const imports = new ImportServiceError("IMPORT", failed);
const screenshot = new ScreenshotRecognitionServiceError("SCREENSHOT", failed);
const ai = new AiCategorizationError("AI", failed);
const captureError = new NotificationCaptureServiceError("CAPTURE", failed, 404);
const categoryError = new CategoryManagementError("CATEGORY", failed);
const settingsError = new AccountSettingsError("SETTINGS", failed);
const fileError = new FileStorageError("FILE", failed);
const recurringError = new RecurringExpenseError("EXPENSE_CHANGED", failed, 409, { version: 2 });
const reauthLimited = new AccountManagementError(429, "ADMIN_REAUTH_RATE_LIMITED", failed, 30);
const account = new AccountManagementError(404, "ACCOUNT_NOT_FOUND", failed);

const recurringAnswer = { status: 409, code: "EXPENSE_CHANGED", occurrence: { version: 2 } };
const amendment = {
  type: "expense", amount: "12.50", currency: "CNY", merchantName: "Shop", description: null,
  categoryId: null, transactionTime: "2026-01-02T03:04:05.000Z", paymentMethod: null,
  operationId: id, expectedRevisionId: revision,
};
const batch = { status: "completed", importedCount: 1, duplicateCount: 2, skippedCount: 3, failedCount: 4 };

const rows: Row[] = [
  { route: "GET auth/session", run: session.GET, service: [{ none: () => null }, "none"], data: { user: { id: "user-a", role: "member", timezone: "Asia/Shanghai" } }, unexpected: "throws" },

  { route: "GET admin/accounts", run: adminAccounts.GET, admin: true, service: [accountManagementService, "list"], invalid: { query: "?page=0" }, error: account, answer: { status: 404, code: "ACCOUNT_NOT_FOUND" }, unexpected: "answers 500" },
  { route: "POST admin/accounts", run: adminAccounts.POST, admin: true, async: true, service: [accountManagementService, "createMember"], body: { email: "a@example.com", displayName: "A", password: "long enough password", adminPassword: "admin password" }, status: 201, invalid: { body: {} }, error: reauthLimited, answer: { status: 429, code: "ADMIN_REAUTH_RATE_LIMITED", headers: { "retry-after": "30" } }, unexpected: "answers 500" },
  { route: "PATCH admin/accounts/[id]/password", run: adminPassword.PATCH, admin: true, async: true, service: [accountManagementService, "resetPassword"], params: { id }, body: { newPassword: "long enough password", password: "long enough password", adminPassword: "admin password" }, invalid: { body: {} }, error: reauthLimited, answer: { status: 429, code: "ADMIN_REAUTH_RATE_LIMITED", headers: { "retry-after": "30" } }, unexpected: "answers 500" },
  { route: "PATCH admin/accounts/[id]/status", run: adminStatus.PATCH, admin: true, service: [accountManagementService, "setDisabled"], params: { id }, body: { disabled: true }, invalid: { body: {} }, error: account, answer: { status: 404, code: "ACCOUNT_NOT_FOUND" }, unexpected: "answers 500" },

  { route: "GET captures/notifications", run: captures.GET, localized: true, service: [notificationCaptureService, "list"], zod: 422, error: captureError, answer: { status: 404, code: "CAPTURE" }, unexpected: "answers 500" },
  { route: "POST captures/notifications", run: captures.POST, localized: true, async: true, service: [notificationCaptureService, "ingest"], body: {}, status: 201, zod: 422, error: captureError, answer: { status: 404, code: "CAPTURE" }, unexpected: "answers 500" },
  { route: "GET captures/notifications/[captureId]", run: capture.GET, localized: true, service: [notificationCaptureService, "get"], params: { captureId: id }, error: captureError, answer: { status: 404, code: "CAPTURE" }, unexpected: "answers 500" },
  { route: "PATCH captures/notifications/[captureId]", run: capture.PATCH, localized: true, service: [notificationCaptureService, "edit"], params: { captureId: id }, body: {}, zod: 422, error: captureError, answer: { status: 404, code: "CAPTURE" }, unexpected: "answers 500" },
  { route: "POST captures/notifications/confirm", run: captureConfirmMany.POST, localized: true, service: [notificationCaptureService, "confirmMany"], body: {}, zod: 422, error: captureError, answer: { status: 404, code: "CAPTURE" }, unexpected: "answers 500" },
  { route: "POST captures/notifications/[captureId]/confirm", run: captureConfirm.POST, localized: true, service: [notificationCaptureService, "confirm"], params: { captureId: id }, body: {}, zod: 422, error: ledger, answer: { status: 409, code: "LEDGER" }, unexpected: "answers 500" },
  { route: "POST captures/notifications/[captureId]/confirm needing review", run: captureConfirm.POST, localized: true, service: [notificationCaptureService, "confirm"], params: { captureId: id }, body: {}, returns: { ...copy, status: "needs_review" }, status: 409, unexpected: "answers 500" },
  { route: "POST captures/notifications/[captureId]/quick-confirm", run: captureQuickConfirm.POST, localized: true, service: [notificationCaptureService, "quickConfirm"], params: { captureId: id }, body: {}, zod: 422, error: captureError, answer: { status: 404, code: "CAPTURE" }, unexpected: "answers 500" },
  { route: "POST captures/notifications/[captureId]/quick-confirm needing review", run: captureQuickConfirm.POST, localized: true, service: [notificationCaptureService, "quickConfirm"], params: { captureId: id }, body: {}, returns: { ...copy, status: "needs_review" }, status: 409, unexpected: "answers 500" },
  { route: "GET captures/settings", run: captureSettings.GET, signInMessage: "Please log in first", service: [notificationCaptureService, "getSettings"], unexpected: "answers 500" },
  { route: "PUT captures/settings", run: captureSettings.PUT, signInMessage: "Please log in first", service: [notificationCaptureService, "updateSettings"], body: {}, zod: 422, unexpected: "answers 500" },

  { route: "GET categories", run: categories.GET, service: [categoryManagementService, "list"], unexpected: "throws" },
  { route: "POST categories", run: categories.POST, service: [categoryManagementService, "create"], body: { name: "Tea", kind: "expense", color: "#112233", icon: "tag" }, status: 201, invalid: { body: {} }, error: categoryError, answer: { status: 400, code: "CATEGORY" }, unexpected: "answers 500" },
  { route: "PATCH categories/[id]", run: category.PATCH, service: [categoryManagementService, "update"], params: { id }, body: { name: "Tea" }, invalid: { params: { id: "" }, body: { name: "Tea" } }, error: categoryError, answer: { status: 400, code: "CATEGORY" }, unexpected: "answers 500" },
  { route: "DELETE categories/[id]", run: category.DELETE, service: [categoryManagementService, "remove"], params: { id }, invalid: { params: { id: "" } }, error: categoryError, answer: { status: 400, code: "CATEGORY" }, unexpected: "answers 500" },
  { route: "PATCH categories/reorder", run: categoryReorder.PATCH, service: [categoryManagementService, "reorder"], body: { ids: [id] }, invalid: { body: {} }, error: categoryError, answer: { status: 400, code: "CATEGORY" }, unexpected: "answers 500" },
  { route: "GET categories/rules", run: merchantRules.GET, service: [categoryManagementService, "listMerchantRules"], unexpected: "throws" },
  { route: "DELETE categories/rules/[id]", run: merchantRule.DELETE, service: [categoryManagementService, "removeMerchantRule"], params: { id }, invalid: { params: { id: "" } }, error: categoryError, answer: { status: 400, code: "CATEGORY" }, unexpected: "answers 500" },
  { route: "POST categories/ai-reclassification/preview", run: reclassifyPreview.POST, async: true, service: [historicalAiReclassificationService, "preview"], body: {}, zod: 422, error: ai, answer: { status: 502, code: "AI" }, unexpected: "answers 500" },
  { route: "POST categories/ai-reclassification/apply", run: reclassifyApply.POST, service: [historicalAiReclassificationService, "apply"], body: { operationId: id, changes: [{ transactionId: id, expectedRevisionId: revision, categoryId: id }] }, invalid: { body: {} }, error: ai, answer: { status: 502, code: "AI" }, unexpected: "answers 500" },

  { route: "DELETE files/[id]", run: file.DELETE, async: true, service: [fileStorageService, "delete"], params: { id }, returns: true, data: { id }, error: fileError, answer: { status: 422, code: "FILE" }, unexpected: "answers 500" },

  { route: "GET imports/files", run: importFiles.GET, service: [importService, "listBatches"], unexpected: "throws" },
  { route: "GET imports/files/[batchId]", run: importBatch.GET, localized: true, service: [importService, "getReview"], params: { batchId: id }, error: imports, answer: { status: 400, code: "IMPORT" }, unexpected: "answers 500" },
  { route: "GET imports/files/[batchId]/result", run: importResult.GET, localized: true, service: [importService, "getReview"], params: { batchId: id }, error: imports, answer: { status: 400, code: "IMPORT" }, unexpected: "answers 500" },
  { route: "POST imports/files/[batchId]/ai-classify", run: importClassify.POST, async: true, service: [importService, "classifyWithAi"], params: { batchId: id }, error: imports, answer: { status: 400, code: "IMPORT" }, unexpected: "answers 500" },
  { route: "POST imports/files/[batchId]/confirm", run: importConfirm.POST, service: [importService, "confirm"], params: { batchId: id }, returns: { batch }, data: { batchId: id, ...batch }, zod: 500, error: ledger, answer: { status: 409, code: "LEDGER" }, unexpected: "answers 500" },
  { route: "PATCH imports/files/[batchId]/mapping", run: importMapping.PATCH, async: true, service: [importService, "updateMapping"], params: { batchId: id }, body: {}, invalid: { body: { unknown: "x" } }, error: imports, answer: { status: 400, code: "IMPORT" }, unexpected: "answers 500" },
  { route: "PATCH imports/files/[batchId]/items/[itemId]", run: importItem.PATCH, localized: true, service: [importService, "setItemDecision"], params: { batchId: id, itemId: id }, body: { action: "decision", decision: "skip" }, invalid: { body: {} }, error: imports, answer: { status: 400, code: "IMPORT" }, unexpected: "answers 500" },

  { route: "GET imports/screenshots", run: screenshots.GET, service: [screenshotRecognitionService, "listJobs"], unexpected: "throws" },
  { route: "GET imports/screenshots/provider", run: screenshotProvider.GET, localized: true, service: [screenshotRecognitionService, "providerInfo"], unexpected: "throws" },
  { route: "GET imports/screenshots/[jobId]", run: screenshotJob.GET, localized: true, service: [screenshotRecognitionService, "getReview"], params: { jobId: id }, error: screenshot, answer: { status: 400, code: "SCREENSHOT" }, unexpected: "answers 500" },
  { route: "POST imports/screenshots/[jobId]/ai-classify", run: screenshotClassify.POST, async: true, service: [screenshotRecognitionService, "classifyWithAi"], params: { jobId: id }, error: screenshot, answer: { status: 400, code: "SCREENSHOT" }, unexpected: "answers 500" },
  { route: "POST imports/screenshots/[jobId]/confirm", run: screenshotConfirm.POST, service: [screenshotRecognitionService, "confirm"], params: { jobId: id }, zod: 500, error: screenshot, answer: { status: 400, code: "SCREENSHOT" }, unexpected: "answers 500" },
  { route: "PATCH imports/screenshots/[jobId]/items/[itemId]", run: screenshotItem.PATCH, localized: true, service: [screenshotRecognitionService, "setDecision"], params: { jobId: id, itemId: id }, body: { decision: "skip" }, invalid: { body: {} }, error: screenshot, answer: { status: 400, code: "SCREENSHOT" }, unexpected: "answers 500" },

  { route: "GET recurring-expenses", run: recurring.GET, service: [recurringExpenseService, "list"], zod: 422, error: recurringError, answer: recurringAnswer, unexpected: "answers 500" },
  { route: "POST recurring-expenses", run: recurring.POST, service: [recurringExpenseService, "create"], body: {}, status: 201, zod: 422, error: ledger, answer: { status: 409, code: "LEDGER" }, unexpected: "answers 500" },
  { route: "PATCH recurring-expenses/[id]", run: recurringRule.PATCH, service: [recurringExpenseService, "update"], params: { id }, body: {}, zod: 422, error: recurringError, answer: recurringAnswer, unexpected: "answers 500" },
  { route: "DELETE recurring-expenses/[id]", run: recurringRule.DELETE, service: [recurringExpenseService, "archive"], params: { id }, body: {}, zod: 422, error: recurringError, answer: recurringAnswer, unexpected: "answers 500" },
  { route: "POST recurring-expenses/occurrences/[id]", run: recurringOccurrence.POST, service: [recurringExpenseService, "resolve"], params: { id }, body: {}, zod: 422, error: recurringError, answer: recurringAnswer, unexpected: "answers 500" },

  { route: "GET settings/ai-categorization", run: aiSettings.GET, localized: true, service: [aiCategorizationSettingsService, "getState"], unexpected: "throws" },
  { route: "PUT settings/ai-categorization", run: aiSettings.PUT, localized: true, service: [aiCategorizationSettingsService, "save"], body: { enabled: false, baseUrl: "https://ai.example/v1", model: "m", responseMode: "json_schema", autoThreshold: 0.9, batchSize: 10, timeoutMs: 10_000, allowInsecureHttp: false, apiKeyAction: { action: "keep" } }, invalid: { body: {} }, error: ai, answer: { status: 502, code: "AI" }, unexpected: "answers 500" },
  { route: "DELETE settings/ai-categorization", run: aiSettings.DELETE, localized: true, service: [aiCategorizationSettingsService, "reset"], unexpected: "throws" },
  { route: "POST settings/ai-categorization/test", run: aiSettingsTest.POST, async: true, service: [aiCategorizationSettingsService, "testConnection"], body: { source: "effective" }, invalid: { body: {} }, error: ai, answer: { status: 502, code: "AI" }, unexpected: "answers 500" },
  { route: "GET settings/files", run: storedFiles.GET, service: [accountSettingsService, "listFiles"], invalid: { query: "?page=0" }, unexpected: "throws" },
  { route: "DELETE settings/files/[id]", run: storedFile.DELETE, localized: true, async: true, service: [accountSettingsService, "removeFile"], params: { id }, invalid: { params: { id: "" } }, error: settingsError, answer: { status: 400, code: "SETTINGS" }, unexpected: "answers 500" },
  { route: "PATCH settings/profile", run: profile.PATCH, service: [accountSettingsService, "updateProfile"], body: { displayName: "A" }, invalid: { body: {} }, error: settingsError, answer: { status: 400, code: "SETTINGS" }, unexpected: "answers 500" },

  { route: "GET statistics/overview", run: statistics.GET, localized: true, service: [statisticsService, "overview"], returns: { ...copy, categoryDistribution: [] }, error: new StatisticsInputError(failed), answer: { status: 400, code: "INVALID_STATISTICS_QUERY" }, unexpected: "throws" },

  { route: "GET transactions", run: transactions.GET, service: [transactionService, "listPage"], invalid: { query: "?page=0" }, error: ledger, answer: { status: 409, code: "LEDGER" }, unexpected: "answers 500" },
  { route: "POST transactions", run: transactions.POST, service: [manualPostingAdapter, "confirm"], body: { ...amendment, confirmation: { id, version: 1 } }, status: 201, returns: { status: "completed", transaction: { id }, confirmationId: "c", outcome: "posted" }, data: { id, postingConfirmation: { id: "c", outcome: "posted" } }, invalid: { body: {} }, error: ledger, answer: { status: 409, code: "LEDGER" }, unexpected: "answers 500" },
  { route: "POST transactions needing review", run: transactions.POST, localized: true, service: [manualPostingAdapter, "confirm"], body: { ...amendment, confirmation: { id, version: 1 } }, status: 409, returns: { ...copy, status: "needs_review" }, unexpected: "answers 500" },
  { route: "GET transactions/[id]", run: transaction.GET, service: [transactionService, "get"], params: { id }, unexpected: "throws" },
  { route: "PATCH transactions/[id]", run: transaction.PATCH, service: [transactionAmendmentAdapter, "amend"], params: { id }, body: amendment, returns: { status: "completed", transaction: { id }, revisionId: "r", revisionNumber: 2 }, data: { id, transactionRevision: { id: "r", number: 2 } }, invalid: { body: {} }, error: ledger, answer: { status: 409, code: "LEDGER" }, unexpected: "answers 500" },
  { route: "PATCH transactions/[id] on a stale revision", run: transaction.PATCH, service: [transactionAmendmentAdapter, "amend"], params: { id }, body: amendment, returns: { ...copy, status: "revision_conflict" }, status: 409, unexpected: "answers 500" },
  { route: "DELETE transactions/[id]", run: transaction.DELETE, service: [ledgerTransactionService, "voidTransaction"], params: { id }, body: { operationId: id, expectedRevisionId: revision }, returns: { status: "completed", operationId: id, targets: [{ transactionId: id }] }, data: { id, operationId: id, transactionRevision: { transactionId: id } }, invalid: { body: {} }, error: ledger, answer: { status: 409, code: "LEDGER" }, unexpected: "answers 500" },
  { route: "DELETE transactions/[id] on a stale revision", run: transaction.DELETE, service: [ledgerTransactionService, "voidTransaction"], params: { id }, body: { operationId: id, expectedRevisionId: revision }, returns: { ...copy, status: "revision_conflict" }, status: 409, unexpected: "answers 500" },
  { route: "POST transactions/bulk-delete", run: bulkDelete.POST, service: [ledgerTransactionService, "voidTransaction"], body: { operationId: id, targets: [{ transactionId: id, expectedRevisionId: revision }] }, returns: { status: "completed", operationId: id, targets: [{ transactionId: id }] }, data: { operationId: id, requestedCount: 1, voidedCount: 1, voidedIds: [id] }, invalid: { body: {} }, error: ledger, answer: { status: 409, code: "LEDGER" }, unexpected: "answers 500" },
  { route: "POST transactions/bulk-delete on a stale revision", run: bulkDelete.POST, service: [ledgerTransactionService, "voidTransaction"], body: { operationId: id, targets: [{ transactionId: id, expectedRevisionId: revision }] }, returns: { ...copy, status: "revision_conflict" }, status: 409, unexpected: "answers 500" },
];

const foreignOrigin = { origin: "https://attacker.example" };
const internalError = {
  error: { code: "INTERNAL_ERROR", message: "Service temporarily unavailable. Try again later" },
};
const originMismatch = { error: { code: "ORIGIN_MISMATCH", message: "Untrusted request origin" } };
const invalidJson = { error: { code: "INVALID_JSON", message: "Request body is not valid JSON" } };

function request(method: string, body?: unknown, headers: Record<string, string> = {}, query = "") {
  return new Request(`http://localhost/api${query}`, {
    method,
    headers: { host: "localhost", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function read(response: Response) {
  return { status: response.status, body: await response.json() };
}

function drive(row: Row) {
  const method = row.route.split(" ")[0]!;
  const reads = method === "GET";
  const run = row.run as RouteFunction;
  return {
    reads,
    call: (options: { body?: unknown; params?: Record<string, string>; headers?: Record<string, string>; query?: string } = {}) =>
      run(
        request(method, reads ? undefined : (options.body ?? row.body), options.headers, options.query),
        { params: Promise.resolve(options.params ?? row.params ?? {}) },
      ),
    stub(outcome: () => unknown) {
      const [object, name] = row.service as [Record<string, () => unknown>, string];
      return vi.spyOn(object, name).mockImplementation(
        row.async
          ? async () => {
              await new Promise((resolve) => setImmediate(resolve));
              return outcome();
            }
          : outcome,
      );
    },
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  mocks.locale = "en";
  mocks.getCurrentUser.mockReset().mockResolvedValue({ id: "user-a", role: "member", timezone: "Asia/Shanghai" });
  mocks.createSession.mockReset();
  mocks.clearSession.mockReset();
  mocks.issueBearerSession.mockReset().mockReturnValue({ token: "secret", expiresAt: "2027-01-01T00:00:00.000Z" });
});

describe.each(rows.map((row) => [row.route, row] as const))("%s", (_, row) => {
  const { reads, call, stub } = drive(row);
  const fail = (error: unknown) => stub(() => { throw error; });

  beforeEach(() => {
    if (row.admin) mocks.getCurrentUser.mockResolvedValue({ id: "user-a", role: "admin" });
  });

  it("answers a valid request", async () => {
    mocks.locale = "zh";
    const returned = row.returns ?? copy;
    const service = stub(() => returned);
    const response = await call({ headers: reads ? foreignOrigin : { origin: "http://localhost" } });
    const data = row.data ?? (row.localized ? { ...(returned as object), warnings: [translated] } : returned);
    expect(await read(response)).toEqual({ status: row.status ?? 200, body: { data } });
    if (row.service[1] === "none" || row.service[1] === "providerInfo") return;
    const received = JSON.stringify(service.mock.calls);
    for (const value of ["user-a", ...Object.values(row.params ?? {})]) expect(received).toContain(value);
  });

  it("checks the session, then the role, then the origin, then the body", async () => {
    const service = stub(() => copy);
    const untrusted = { headers: foreignOrigin, body: "{" };

    if (!reads) {
      expect(await read(await call(untrusted))).toEqual({ status: 403, body: originMismatch });
    }
    if (row.body !== undefined) {
      expect(await read(await call({ body: "{", params: row.invalid?.params }))).toEqual({ status: 400, body: invalidJson });
    }
    if (row.admin) {
      mocks.getCurrentUser.mockResolvedValue({ id: "user-a", role: "member" });
      expect(await read(await call(untrusted))).toEqual({
        status: 403,
        body: { error: { code: "ADMIN_REQUIRED", message: "Only administrators can manage accounts" } },
      });
    }
    mocks.getCurrentUser.mockResolvedValue(null);
    expect(await read(await call(untrusted))).toEqual({
      status: 401,
      body: { error: { code: "UNAUTHENTICATED", message: row.signInMessage ?? "Sign in first" } },
    });
    expect(service).not.toHaveBeenCalled();
  });

  if (row.invalid) it("rejects invalid input", async () => {
    const service = stub(() => copy);
    expect(await read(await call(row.invalid))).toEqual({
      status: 422,
      body: { error: { code: "VALIDATION_ERROR", message: "Check your entries", fieldErrors: expect.any(Object) } },
    });
    expect(service).not.toHaveBeenCalled();
  });

  if (row.zod) it(`answers ${row.zod} to a ZodError from the service`, async () => {
    fail(new ZodError([]));
    expect(await read(await call())).toEqual({
      status: row.zod,
      body: row.zod === 500
        ? internalError
        : { error: { code: "VALIDATION_ERROR", message: "Check your entries", fieldErrors: {} } },
    });
  });

  if (row.error) it("passes on a service error", async () => {
    fail(row.error);
    const response = await call();
    const { status, code, headers, occurrence } = row.answer!;
    expect(response.headers.get("retry-after")).toBe(headers?.["retry-after"] ?? null);
    expect(await read(response)).toEqual({
      status,
      body: { error: { code, message: failed }, ...(occurrence ? { occurrence } : {}) },
    });
  });

  if (row.service[1] !== "none") it(`${row.unexpected} on an unexpected error`, async () => {
    const error = new Error("database is locked");
    fail(error);
    if (row.unexpected === "throws") await expect(call()).rejects.toBe(error);
    else expect(await read(await call())).toEqual({ status: 500, body: internalError });
  });
});

describe.each([
  { name: "login", run: login.POST, data: { user: { id: "user-a" } } },
  { name: "token", run: token.POST, data: { tokenType: "Bearer", accessToken: "secret", expiresAt: "2027-01-01T00:00:00.000Z", user: { id: "user-a" } } },
])("POST auth/$name", ({ name, run, data }) => {
  const credentials = { email: "User@Example.com", password: "password" };

  it("signs in without an existing session", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    const authenticate = vi.spyOn(authService, "authenticateLogin")
      .mockResolvedValue({ status: "authenticated", user: { id: "user-a" } } as never);
    expect(await read(await run(request("POST", credentials)))).toEqual({ status: 200, body: { data } });
    expect(authenticate).toHaveBeenCalledWith({ email: "user@example.com", password: "password" });
    expect(mocks.createSession.mock.calls).toEqual(name === "login" ? [["user-a"]] : []);
    expect(mocks.issueBearerSession.mock.calls).toEqual(name === "token" ? [["user-a"]] : []);
  });

  it("checks the origin, then the body", async () => {
    expect(await read(await run(request("POST", "{", foreignOrigin)))).toEqual({ status: 403, body: originMismatch });
    expect(await read(await run(request("POST", "{")))).toEqual({ status: 400, body: invalidJson });
    expect(await read(await run(request("POST", {})))).toMatchObject({ status: 422, body: { error: { code: "VALIDATION_ERROR" } } });
  });

  it.each([
    [{ status: "rate_limited", retryAfterSeconds: 60 }, 429, "RATE_LIMITED", "Too many login attempts. Try again later"],
    [{ status: "invalid" }, 401, "INVALID_CREDENTIALS", "Incorrect email or password"],
    [{ status: "disabled" }, 403, "ACCOUNT_DISABLED", "Account disabled. Contact the administrator"],
    [{ status: "not_initialized" }, 503, "NOT_INITIALIZED", "System not initialized. Create an administrator through the web app first"],
  ])("refuses %o", async (result, status, code, text) => {
    vi.spyOn(authService, "authenticateLogin").mockResolvedValue(result as never);
    const response = await run(request("POST", credentials));
    expect(response.headers.get("retry-after")).toBe(status === 429 ? "60" : null);
    expect(await read(response)).toEqual({ status, body: { error: { code, message: text } } });
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(mocks.issueBearerSession).not.toHaveBeenCalled();
  });

  it("leaves an unexpected error to Next", async () => {
    const error = new Error("database is locked");
    vi.spyOn(authService, "authenticateLogin").mockRejectedValue(error);
    await expect(run(request("POST", credentials))).rejects.toBe(error);
  });
});

describe("POST auth/logout", () => {
  it("needs a trusted origin but no session", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    expect(await read(await logout.POST(request("POST", undefined, foreignOrigin)))).toEqual({ status: 403, body: originMismatch });
    expect(mocks.clearSession).not.toHaveBeenCalled();
    expect(await read(await logout.POST(request("POST")))).toEqual({ status: 200, body: { data: { success: true } } });
    expect(mocks.clearSession).toHaveBeenCalledOnce();
  });
});

describe("POST setup/admin", () => {
  const body = { setupToken: "token", email: "a@example.com", password: "long enough password" };

  it("creates the administrator and signs them in", async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    vi.spyOn(setupService, "initializeAdmin").mockResolvedValue({ id, email: "a@example.com" });
    expect(await read(await setupAdmin.POST(request("POST", body)))).toEqual({
      status: 201,
      body: { data: { user: { id, email: "a@example.com", role: "admin" } } },
    });
    expect(mocks.createSession).toHaveBeenCalledWith(id);
  });

  it("rejects bad requests and failed setups", async () => {
    expect(await read(await setupAdmin.POST(request("POST", "{", foreignOrigin)))).toEqual({ status: 403, body: originMismatch });
    expect(await read(await setupAdmin.POST(request("POST", "{")))).toEqual({ status: 400, body: invalidJson });
    expect(await read(await setupAdmin.POST(request("POST", {})))).toMatchObject({ status: 422, body: { error: { code: "VALIDATION_ERROR" } } });

    const initialize = vi.spyOn(setupService, "initializeAdmin");
    initialize.mockRejectedValue(new SetupServiceError(403, "INVALID_SETUP_TOKEN", failed));
    expect(await read(await setupAdmin.POST(request("POST", body)))).toEqual({
      status: 403,
      body: { error: { code: "INVALID_SETUP_TOKEN", message: failed } },
    });
    initialize.mockRejectedValue(new Error("disk full"));
    expect(await read(await setupAdmin.POST(request("POST", body)))).toEqual({
      status: 500,
      body: { error: { code: "INTERNAL_ERROR", message: "Initialization failed. Try again later" } },
    });
    expect(mocks.createSession).not.toHaveBeenCalled();
  });
});

describe("GET files/[id]", () => {
  const context = { params: Promise.resolve({ id }) };

  it("downloads the owner's file", async () => {
    vi.spyOn(fileStorageService, "read").mockResolvedValue({
      record: { originalName: "账单.csv", kind: "bill", mimeType: "text/csv" },
      bytes: Buffer.from("a,b"),
    } as never);
    const response = await file.GET(request("GET"), context);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("a,b");
    expect(Object.fromEntries(response.headers)).toEqual({
      "content-type": "text/csv",
      "content-length": "3",
      "content-disposition": "attachment; filename*=UTF-8''%E8%B4%A6%E5%8D%95.csv",
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
      "cross-origin-resource-policy": "same-origin",
    });
  });

  it("answers a missing session and a missing file", async () => {
    vi.spyOn(fileStorageService, "read").mockRejectedValue(new FileStorageError("FILE_NOT_FOUND", "File not found", 404));
    vi.spyOn(fileStorageService, "delete").mockResolvedValue(false);
    const missing = { status: 404, body: { error: { code: "FILE_NOT_FOUND", message: "File not found" } } };
    expect(await read(await file.GET(request("GET"), context))).toEqual(missing);
    expect(await read(await file.DELETE(request("DELETE"), context))).toEqual(missing);
    mocks.getCurrentUser.mockResolvedValue(null);
    expect((await file.GET(request("GET"), context)).status).toBe(401);
  });
});

describe("GET transactions/[id]", () => {
  it("answers 404 for a transaction the user does not have", async () => {
    vi.spyOn(transactionService, "get").mockReturnValue(null);
    expect(await read(await transaction.GET(request("GET"), { params: Promise.resolve({ id }) }))).toEqual({
      status: 404,
      body: { error: { code: "TRANSACTION_NOT_FOUND", message: "Transaction not found" } },
    });
  });
});

describe.each([
  { name: "files", run: importFiles.POST, field: "file", missing: "MISSING_FILE", service: importService, status: 201, data: copy, returns: copy },
  { name: "screenshots", run: screenshots.POST, field: "images", missing: "MISSING_IMAGES", service: screenshotRecognitionService, status: 201, data: { jobId: "job", status: "reviewing" }, returns: { jobId: "job", job: { status: "reviewing" } } },
].map((row) => [row.name, row] as const))("POST imports/%s", (_, { run, field, missing, service, status, data, returns }) => {
  function upload(headers: Record<string, string> = {}, name = field) {
    const form = new FormData();
    form.append(name, new File(["a"], "a.csv"));
    return new Request("http://localhost/api", { method: "POST", headers: { host: "localhost", ...headers }, body: form });
  }

  it("stages the upload", async () => {
    vi.spyOn(service, "upload").mockResolvedValue(returns as never);
    expect(await read(await run(upload()))).toEqual({ status, body: { data } });
  });

  it("checks the session, then the origin, then the form", async () => {
    expect(await read(await run(upload({}, "other")))).toMatchObject({ status: 400, body: { error: { code: missing } } });
    expect(await read(await run(upload({ "content-length": "99999999" })))).toMatchObject({ status: 413, body: { error: { code: "REQUEST_TOO_LARGE" } } });
    expect(await read(await run(upload(foreignOrigin)))).toEqual({ status: 403, body: originMismatch });
    mocks.getCurrentUser.mockResolvedValue(null);
    expect((await run(upload(foreignOrigin))).status).toBe(401);
  });

  it.each([
    [new ReceiptRecognitionError("RECEIPT", failed), 422, { error: { code: "RECEIPT", message: failed } }],
    [new ZodError([]), 500, internalError],
    [new Error("disk full"), 500, internalError],
  ])("answers %s", async (error, expected, body) => {
    vi.spyOn(service, "upload").mockRejectedValue(error);
    expect(await read(await run(upload()))).toEqual({ status: expected, body });
  });
});
