// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ReceiptReviewClient } from "./receipt-review-client";
import type {
  ReceiptCategory,
  ReceiptRecognitionItem,
  ReceiptRecognitionReview,
} from "./types";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => router,
}));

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
  categoryId: "food",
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

const categories: ReceiptCategory[] = [{ id: "food", name: "Food", kind: "expense" }];

function reviewWith(status: string, items = [item]): ReceiptRecognitionReview {
  return {
    job: { id: "job-1", status, providerId: "mock", createdAt: "2026-07-15T06:00:00.000Z" },
    items,
  };
}

function jsonResponse(data: unknown) {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function serveReview(review: ReceiptRecognitionReview) {
  return vi.fn<typeof fetch>(async (input) =>
    jsonResponse(String(input) === "/api/categories" ? categories : review),
  );
}

function requestedUrls(fetchMock: ReturnType<typeof serveReview>) {
  return fetchMock.mock.calls.map(([input]) => String(input));
}

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(() => {
  router.push.mockReset();
  router.refresh.mockReset();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ReceiptReviewClient", () => {
  it("renders prefetched review data immediately with zero initial requests", async () => {
    const fetchMock = serveReview(reviewWith("reviewing"));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ReceiptReviewClient
        jobId="job-1"
        aiEnabled={false}
        initialReview={reviewWith("reviewing")}
        initialCategories={categories}
      />,
    );

    expect(screen.queryByLabelText("Loading recognition results")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open payment.png Original image" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Confirm import 1 transactions" })).toBeEnabled();
    await advance(10_000);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("polls a processing job until it reaches review, refreshes router cache, and stops polling", async () => {
    const fetchMock = serveReview(reviewWith("reviewing"));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ReceiptReviewClient
        jobId="job-1"
        aiEnabled={false}
        initialReview={reviewWith("processing", [])}
        initialCategories={[]}
      />,
    );

    expect(screen.getByText("Recognizing images")).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();

    await advance(2_000);
    expect(requestedUrls(fetchMock)).toEqual([
      "/api/imports/screenshots/job-1",
      "/api/categories",
    ]);
    expect(screen.queryByText("Recognizing images")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open payment.png Original image" })).toBeVisible();
    expect(router.refresh).toHaveBeenCalledTimes(1);

    await advance(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refreshes router cache when an item decision changes and syncs refreshed server props", async () => {
    const skippedItem: ReceiptRecognitionItem = { ...item, decision: "skip" };
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(skippedItem));
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(
      <ReceiptReviewClient
        jobId="job-1"
        aiEnabled={false}
        initialReview={reviewWith("reviewing")}
        initialCategories={categories}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Do not import this screenshot" }));
    await advance(0);

    expect(router.refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Confirm import 0 transactions" })).toBeEnabled();

    rerender(
      <ReceiptReviewClient
        jobId="job-1"
        aiEnabled={false}
        initialReview={reviewWith("reviewing", [{ ...item, merchantName: "Updated cafe" }])}
        initialCategories={categories}
      />,
    );

    expect(screen.getByDisplayValue("Updated cafe")).toBeVisible();
  });
});
