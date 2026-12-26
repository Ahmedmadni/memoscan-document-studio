import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageEditor } from "@/components/PageEditor";
import type { PageRecord } from "@/lib/db";
import { I18nProvider } from "@/lib/i18n";
import { defaultSettings } from "@/lib/imaging";

vi.mock("@/lib/imaging", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/imaging")>();
  return {
    ...actual,
    loadImageCanvas: vi.fn(async () => document.createElement("canvas")),
    scaleCanvas: vi.fn((canvas: HTMLCanvasElement) => canvas),
    rotateCanvas: vi.fn((canvas: HTMLCanvasElement) => canvas),
    processPage: vi.fn((canvas: HTMLCanvasElement) => canvas),
  };
});

beforeEach(() => {
  localStorage.setItem("waraqah.lang", "en");
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
    "data:image/jpeg;base64,dGVzdA==",
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("page editor pending save", () => {
  it.each(["Save", "Apply to all pages"])("locks Cancel during %s", async (action) => {
    const image = new Blob(["synthetic"], { type: "image/jpeg" });
    const page: PageRecord = {
      id: "page",
      docId: "document",
      original: image,
      processed: image,
      thumb: "data:image/jpeg;base64,dGVzdA==",
      width: 64,
      height: 64,
      settings: defaultSettings(),
      autoDetected: false,
      createdAt: 1,
    };
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const onSave = vi.fn(() => pending);
    const onApplyAll = vi.fn(() => pending);
    const onClose = vi.fn();
    render(
      <I18nProvider>
        <PageEditor page={page} onSave={onSave} onApplyAll={onApplyAll} onClose={onClose} />
      </I18nProvider>,
    );
    const next = screen.getByRole("button", { name: "Next" });
    await waitFor(() => expect(next).toBeEnabled());
    fireEvent.click(next);
    fireEvent.click(screen.getByRole("button", { name: action }));
    try {
      expect(action === "Save" ? onSave : onApplyAll).toHaveBeenCalledTimes(1);
      const cancel = screen.getByRole("button", { name: "Cancel" });
      expect(cancel).toBeDisabled();
      fireEvent.click(cancel);
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      await act(async () => release());
    }
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(onClose).toHaveBeenCalledTimes(action === "Save" ? 1 : 0);
  });
});
