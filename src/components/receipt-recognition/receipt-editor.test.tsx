// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ReceiptEditor } from "./receipt-editor";
import type { ReceiptCategory, ReceiptRecognitionItem } from "./types";

const item: ReceiptRecognitionItem = {
  id: "item-1",
  fileId: "file-1",
  fileName: "payment.png",
  previewUrl: "/api/files/file-1",
  status: "recognized",
  errorMessage: null,
  transactionTime: "2026-07-15T06:00:00.000Z",
  type: "expense",
  amountMinor: 1280,
  currency: "CNY",
  merchantName: "Corner cafe",
  categoryId: null,
  suggestedCategory: null,
  description: null,
  paymentMethod: null,
  platformTransactionId: null,
  transactionStatus: null,
  confidence: 0.9,
  warnings: [],
  duplicateKind: null,
  decision: "import",
};

const categories: ReceiptCategory[] = [
  { id: "food", name: "Food", kind: "expense" },
  { id: "salary", name: "Salary", kind: "income" },
  { id: "other", name: "Other", kind: "both" },
];

const suggestion = {
  categoryId: "food",
  categoryName: "Food",
  status: "needs_review",
  confidence: 0.8,
  reason: "Cafe",
} as unknown as ReceiptRecognitionItem["categorySuggestion"];

function setup(overrides: Partial<ReceiptRecognitionItem> = {}) {
  const onUpdated = vi.fn();
  const onDirtyChange = vi.fn();
  render(
    <ReceiptEditor
      jobId="job-1"
      item={{ ...item, ...overrides }}
      categories={categories}
      onUpdated={onUpdated}
      onDirtyChange={onDirtyChange}
    />,
  );
  return { onUpdated, onDirtyChange };
}

function stubFetch(status: number, payload: unknown = {}) {
  const fetchMock = vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const button = (name: string) => screen.getByRole("button", { name });
const editMerchant = (value: string) =>
  fireEvent.change(screen.getByDisplayValue("Corner cafe"), { target: { value } });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ReceiptEditor requests", () => {
  it("saves edited fields and reports the item clean", async () => {
    const fetchMock = stubFetch(200);
    const { onUpdated, onDirtyChange } = setup();
    editMerchant("Tea house");
    expect(onDirtyChange).toHaveBeenLastCalledWith("item-1", true);

    fireEvent.click(button("Save fields"));
    expect(button("Saving…")).toBeDisabled();
    expect(await screen.findByText("Saved")).toBeVisible();

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/api/imports/screenshots/job-1/items/item-1",
    );
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("PATCH");
    expect(onUpdated).toHaveBeenCalledWith(
      "item-1",
      expect.objectContaining({ merchantName: "Tea house", amountMinor: 1280 }),
    );
    expect(onDirtyChange).toHaveBeenLastCalledWith("item-1", false);
  });

  it("keeps the edits when saving fails", async () => {
    stubFetch(500);
    const { onUpdated } = setup();
    editMerchant("Tea house");
    fireEvent.click(button("Save fields"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Failed to save. Check your entries",
    );
    expect(screen.getByDisplayValue("Tea house")).toBeVisible();
    expect(button("Save fields")).toBeEnabled();
    expect(onUpdated).not.toHaveBeenCalled();
  });

  it("drops unsaved edits once the item is skipped", async () => {
    const fetchMock = stubFetch(200);
    const { onUpdated, onDirtyChange } = setup();
    editMerchant("Tea house");
    fireEvent.click(button("Do not import this screenshot"));
    expect(button("Do not import this screenshot")).toBeDisabled();
    expect(button("Save fields")).toBeEnabled();

    expect(await screen.findByDisplayValue("Corner cafe")).toBeVisible();
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      decision: "skip",
    });
    expect(onUpdated).toHaveBeenCalledWith("item-1", { decision: "skip" });
    expect(onDirtyChange).toHaveBeenLastCalledWith("item-1", false);
  });

  it("explains a failed decision", async () => {
    stubFetch(500);
    setup();
    fireEvent.click(button("Do not import this screenshot"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Selection was not saved. Try again",
    );
    expect(button("Do not import this screenshot")).toBeEnabled();
  });

  it("shows the values returned after adopting the AI category", async () => {
    const adopted = { ...item, categoryId: "food", merchantName: "Adopted cafe" };
    const fetchMock = stubFetch(200, { data: adopted });
    const { onUpdated } = setup({ categorySuggestion: suggestion });
    fireEvent.click(button("Use suggestion"));

    expect(await screen.findByDisplayValue("Adopted cafe")).toBeVisible();
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      action: "adopt_ai",
    });
    expect(onUpdated).toHaveBeenCalledWith("item-1", adopted);
  });

  it("explains a failed adoption", async () => {
    stubFetch(500);
    setup({ categorySuggestion: suggestion });
    fireEvent.click(button("Use suggestion"));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "AI Failed to adopt category suggestion. Try again",
      ),
    );
  });
});

describe("ReceiptEditor categories", () => {
  it.each([
    [null, ["Food", "Other"]],
    ["transfer", ["Food", "Other"]],
    ["income", ["Salary", "Other"]],
  ] as const)("offers the categories that fit type %s", (type, expected) => {
    Element.prototype.scrollIntoView = vi.fn();
    setup({ type });
    fireEvent.click(screen.getByLabelText("Category"));
    const listbox = screen.getByRole("listbox");
    expect(
      ["Food", "Salary", "Other"].filter((name) =>
        within(listbox).queryByText(name),
      ),
    ).toEqual(expected);
  });
});
