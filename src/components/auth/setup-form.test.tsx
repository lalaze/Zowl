// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";

import { SetupForm } from "./setup-form";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps administrator setup editable after a network failure", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
  render(<SetupForm />);
  for (const [label, value] of [
    ["Setup secret", "local-only"],
    ["Administrator email", "setup@zowl.local"],
    ["Administrator password", "test-password"],
    ["Confirm password", "test-password"],
  ]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  const submit = screen.getByRole("button", { name: "Create administrator and open Zowl" });
  fireEvent.click(submit);
  expect(await screen.findByRole("alert")).toHaveTextContent("Network connection failed");
  expect(screen.getByLabelText("Administrator email")).toHaveValue("setup@zowl.local");
  expect(submit).toBeEnabled();
});
