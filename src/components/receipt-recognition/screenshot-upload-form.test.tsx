// @vitest-environment jsdom

import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ScreenshotUploadForm } from "./screenshot-upload-form";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

function image(name: string, type = "image/png", size = 4) {
  const file = new File(["data"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

function drop(...files: File[]) {
  fireEvent.drop(screen.getByText("Select or drag payment screenshots"), {
    dataTransfer: { files },
  });
}

beforeEach(() => {
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: vi.fn(() => "blob:screenshot"),
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(cleanup);

// jsdom has no DragEvent, so relatedTarget must be set by hand.
function dragLeave(area: Element, relatedTarget: Element) {
  const event = createEvent.dragLeave(area);
  Object.defineProperty(event, "relatedTarget", { value: relatedTarget });
  fireEvent(area, event);
}

describe("ScreenshotUploadForm", () => {
  it("adds every dropped image", () => {
    render(<ScreenshotUploadForm providerMode="mock" />);
    drop(image("one.png"), image("two.webp", "image/webp"));

    expect(screen.getByText("Selected 2 images")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([
    [image("note.pdf", "application/pdf"), "note.pdf is not a PNG, JPEG or WebP image"],
    [image("photo.gif"), "photo.gif is not a PNG, JPEG or WebP image"],
    [image("empty.png", "image/png", 0), "empty.png must be smaller than 8 MiB"],
    [image("big.png", "image/png", 8 * 1024 * 1024 + 1), "big.png must be smaller than 8 MiB"],
  ])("rejects a drop that contains an unusable file", (file, message) => {
    render(<ScreenshotUploadForm providerMode="mock" />);
    drop(image("fine.png"), file);

    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByText("Selected 1 images")).not.toBeInTheDocument();
  });

  it("highlights the drop area only while files are over it", () => {
    render(<ScreenshotUploadForm providerMode="mock" />);
    const target = screen.getByText("Select or drag payment screenshots");
    const area = target.closest(".border-dashed")!;

    fireEvent.dragEnter(area);
    expect(area).toHaveClass("bg-tint-amber");
    dragLeave(area, target);
    expect(area).toHaveClass("bg-tint-amber");
    dragLeave(area, document.body);
    expect(area).not.toHaveClass("bg-tint-amber");
  });
});
