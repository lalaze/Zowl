// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ImportDuplicateReviewDialog } from "./import-duplicate-review-dialog";
import { ImportErrorReviewDialog } from "./import-error-review-dialog";
import type { CategoryOption, ReviewItem } from "./import-item-editor";

const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn() }));
const scrollIntoView = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () =>
    new URLSearchParams("page=2&reviewErrors=1&reviewDuplicates=1"),
}));

const item = {
  id: "item-1",
  rowNumber: 7,
  rawData: {},
  normalizedData: null,
  validationErrors: [],
  warnings: [],
  duplicateStatus: "unique",
  duplicateTransactionId: null,
  decision: "pending",
  enrichmentData: null,
} as unknown as ReviewItem;

const categories: CategoryOption[] = [
  { id: "food", name: "Food", kind: "expense" },
  { id: "salary", name: "Salary", kind: "income" },
  { id: "other", name: "Other", kind: "both" },
];

function errorDialog(reviewItem: ReviewItem | null) {
  return (
    <ImportErrorReviewDialog
      batchId="batch-1"
      item={reviewItem}
      categories={categories}
      remainingCount={3}
    />
  );
}

function duplicateDialog(reviewItem: ReviewItem | null) {
  return (
    <ImportDuplicateReviewDialog
      batchId="batch-1"
      item={reviewItem}
      matchedItem={null}
      matchedTransaction={null}
      categories={categories}
      remainingCount={3}
    />
  );
}

function stubFetch(status: number, payload: unknown = {}) {
  const fetchMock = vi.fn<typeof fetch>(
    async () => new Response(JSON.stringify(payload), { status }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const button = (name: string) => screen.getByRole("button", { name });
const inertHalf = (element: HTMLElement) =>
  element.closest('[inert][aria-hidden="true"]');

beforeEach(() => {
  router.refresh.mockReset();
  router.replace.mockReset();
  scrollIntoView.mockReset();
  Element.prototype.scrollIntoView = scrollIntoView;
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each<{
  name: string;
  dialog: (reviewItem: ReviewItem | null) => ReactElement;
  skipFailure: string;
  completeText: string;
  closedQuery: string;
  scrolls: boolean;
}>([
  {
    name: "ImportErrorReviewDialog",
    dialog: errorDialog,
    skipFailure: "Failed to skip. Try again later",
    completeText: "All error records reviewed",
    closedQuery: "page=2&reviewDuplicates=1",
    scrolls: true,
  },
  {
    name: "ImportDuplicateReviewDialog",
    dialog: duplicateDialog,
    skipFailure: "Processing failed. Try again later",
    completeText: "All possible duplicates reviewed",
    closedQuery: "page=2&reviewErrors=1",
    scrolls: false,
  },
])("$name", ({ dialog, skipFailure, completeText, closedQuery, scrolls }) => {
  it("skips the item and refreshes the review", async () => {
    const fetchMock = stubFetch(200);
    render(dialog(item));

    fireEvent.click(button("Skip this item"));
    expect(button("Skipping…")).toBeDisabled();
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/api/imports/files/batch-1/items/item-1",
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      action: "decision",
      decision: "skip",
    });
    await waitFor(() => expect(button("Skip this item")).toBeEnabled());
  });

  it("says that the payment was voided before", () => {
    const message = "Posted before and then voided. Importing posts it again";
    render(dialog({ ...item, warnings: [{ code: "VOIDED_BEFORE", message }] }));

    expect(screen.getByText(message)).toBeVisible();
  });

  it("shows its own message when skipping fails", async () => {
    stubFetch(500);
    render(dialog(item));

    fireEvent.click(button("Skip this item"));

    expect(await screen.findByText(skipFailure)).toBeVisible();
    expect(button("Skip this item")).toBeEnabled();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("swaps the actions with a fresh editor and keeps the hidden half inert", async () => {
    render(dialog(item));
    const actions = button("Edit manually");
    expect(inertHalf(actions)).toBeNull();
    expect(inertHalf(screen.getByLabelText("Merchant name"))).not.toBeNull();

    fireEvent.click(actions);
    const merchant = screen.getByLabelText("Merchant name");
    expect(inertHalf(merchant)).toBeNull();
    expect(inertHalf(actions)).not.toBeNull();
    fireEvent.change(merchant, { target: { value: "Draft" } });
    if (scrolls) {
      await waitFor(() =>
        expect(scrollIntoView).toHaveBeenCalledWith({
          behavior: "smooth",
          block: "nearest",
        }),
      );
      expect(scrollIntoView.mock.contexts[0]).toContainElement(merchant);
    } else {
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(scrollIntoView).not.toHaveBeenCalled();
    }

    fireEvent.click(screen.getByText("Cancel"));
    expect(inertHalf(screen.getByLabelText("Merchant name"))).not.toBeNull();
    fireEvent.click(button("Edit manually"));
    expect(screen.getByLabelText("Merchant name")).toHaveValue("");
  });

  it("offers a way back when nothing is left", () => {
    render(dialog(null));

    expect(screen.getByText(completeText)).toBeVisible();
    fireEvent.click(button("Back to transaction review"));

    expect(router.replace).toHaveBeenCalledWith(
      `/imports/files/batch-1/review?${closedQuery}`,
    );
  });
});

describe("ImportDuplicateReviewDialog decisions", () => {
  it("imports anyway while locking the other actions", async () => {
    const fetchMock = stubFetch(200);
    render(duplicateDialog(item));

    fireEvent.click(button("Import anyway"));
    expect(button("Confirming…")).toBeDisabled();
    expect(button("Skip this item")).toBeDisabled();
    expect(button("Edit manually")).toBeDisabled();
    await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));

    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      action: "decision",
      decision: "import_anyway",
    });
  });
});

describe("ImportItemEditor categories", () => {
  function categoryNames() {
    fireEvent.click(screen.getByLabelText("Category"));
    const listbox = screen.getByRole("listbox");
    return ["Food", "Salary", "Other"].filter((name) =>
      within(listbox).queryByText(name),
    );
  }

  it("offers expense categories until a type is chosen", () => {
    render(errorDialog(item));
    fireEvent.click(button("Edit manually"));
    expect(categoryNames()).toEqual(["Food", "Other"]);
  });

  it("offers income categories for refunds", () => {
    render(
      errorDialog({
        ...item,
        normalizedData: { type: "refund" } as ReviewItem["normalizedData"],
      }),
    );
    fireEvent.click(button("Edit manually"));
    expect(categoryNames()).toEqual(["Salary", "Other"]);
  });
});
