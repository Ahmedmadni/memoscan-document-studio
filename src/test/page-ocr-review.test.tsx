import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageOcrReview } from "@/components/PageOcrReview";
import { I18nProvider } from "@/lib/i18n";
import { OCR_ASSETS_UNAVAILABLE } from "@/lib/app-local-ocr";
import type { OcrResult } from "@/lib/ocr";

const first = new Blob(["first"], { type: "image/png" });
const second = new Blob(["second"], { type: "image/png" });
const extract = "Extract text on device";
const stop = "Stop extracting";
const aCopy = "Copy reviewed text";
const resultName = "Text to review and correct";
const reviewText = "I checked the amounts, dates, and references against the original";
const fixture = { text: "Invoice AB-2049 | 15.50", confidence: 97 };
function setup(recognize = vi.fn().mockResolvedValue(fixture)) {
  const onClose = vi.fn();
  const view = (image: Blob) => (
    <I18nProvider>
      <PageOcrReview image={image} onClose={onClose} recognize={recognize} />
    </I18nProvider>
  );
  return { ...render(view(first)), recognize, view };
}
beforeEach(() => {
  localStorage.setItem("waraqah.lang", "en");
});
afterEach(() => {
  localStorage.removeItem("waraqah.lang");
});
describe("on-device OCR review", () => {
  it("gates copy on manual verification and does not change the recognized financial text", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    setup();
    fireEvent.click(screen.getByRole("button", { name: extract }));
    const field = await screen.findByRole("textbox", { name: resultName });
    expect(field).toHaveValue(fixture.text);
    expect(screen.getByText(/Arabic-Indic numerals/)).toBeInTheDocument();
    const button = screen.getByRole("button", { name: aCopy });
    expect(button).toBeDisabled();
    const checkbox = screen.getByRole("checkbox", { name: reviewText });
    fireEvent.click(checkbox);
    expect(button).toBeEnabled();
    fireEvent.change(field, { target: { value: "Verified manually: 15.50" } });
    expect(button).toBeDisabled();
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(checkbox);
    fireEvent.click(button);
    expect(await screen.findByRole("status")).toHaveTextContent("Text copied");
    expect(writeText).toHaveBeenCalledWith("Verified manually: 15.50");
  });

  it("reports missing local assets without reusing a result, and allows explicit retry", async () => {
    const recognize = vi
      .fn()
      .mockRejectedValueOnce(new Error(OCR_ASSETS_UNAVAILABLE))
      .mockResolvedValue(fixture);
    setup(recognize);
    fireEvent.click(screen.getByRole("button", { name: extract }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/image was not sent/);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(recognize).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: extract }));
    expect(await screen.findByRole("textbox", { name: resultName })).toHaveValue(fixture.text);
  });

  it("cancels and discards late completion, even while a later image is being recognized", async () => {
    let settle!: (result: OcrResult) => void;
    const recognize = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<OcrResult>((resolve) => {
            settle = resolve;
          }),
      )
      .mockResolvedValue(fixture);
    const mounted = setup(recognize);
    fireEvent.click(screen.getByRole("button", { name: extract }));
    const signal = recognize.mock.calls[0][2] as AbortSignal;
    fireEvent.click(screen.getByRole("button", { name: stop }));
    expect(signal.aborted).toBe(true);
    mounted.rerender(mounted.view(second));
    fireEvent.click(screen.getByRole("button", { name: extract }));
    expect(await screen.findByRole("textbox", { name: resultName })).toHaveValue(fixture.text);
    await act(async () => settle({ text: "STALE FIRST IMAGE", confidence: 90 }));
    expect(screen.getByRole("textbox", { name: resultName })).toHaveValue(fixture.text);
  });

  it("clears completed text and copy approval when the page changes", async () => {
    const mounted = setup();
    fireEvent.click(screen.getByRole("button", { name: extract }));
    await screen.findByRole("textbox", { name: resultName });
    fireEvent.click(screen.getByRole("checkbox", { name: reviewText }));
    mounted.rerender(mounted.view(second));
    expect(screen.queryByRole("textbox", { name: resultName })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: aCopy })).not.toBeInTheDocument();
    expect(mounted.recognize).toHaveBeenCalledTimes(1);
  });
});
