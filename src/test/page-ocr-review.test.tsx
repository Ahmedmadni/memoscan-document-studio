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
const verifiedAmount = () => screen.getByRole("radio", { name: /I compared each amount/ });
const uncertainAmount = () => screen.getByRole("radio", { name: /An amount is missing/ });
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
function setupComparison(recognize = vi.fn(), exportText = vi.fn()) {
  const createObjectURL = vi.fn(() => "blob:synthetic-scan");
  const revokeObjectURL = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL = createObjectURL;
      static override revokeObjectURL = revokeObjectURL;
    },
  );
  const view = render(
    <I18nProvider>
      <PageOcrReview
        image={first}
        originalImage={second}
        onClose={vi.fn()}
        recognize={recognize}
        exportText={exportText}
      />
    </I18nProvider>,
  );
  return { ...view, recognize, createObjectURL, revokeObjectURL };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("source comparison", () => {
  it("keeps conflicting amounts visible, marks disagreement and never selects or copies either automatically", async () => {
    const recognize = vi
      .fn()
      .mockResolvedValueOnce({ text: "Invoice AB-2049\nTotal 0", confidence: 93 })
      .mockResolvedValueOnce({ text: "Invoice AB-2049\nTotal 15.50", confidence: 95 });
    const { createObjectURL, revokeObjectURL } = setupComparison(recognize);
    const source = screen.getByRole("combobox", { name: "OCR source image" });
    const checked = () => screen.getByRole("checkbox", { name: reviewText });
    fireEvent.click(screen.getByRole("button", { name: extract }));
    expect(await screen.findByRole("textbox", { name: resultName })).toHaveValue(
      "Invoice AB-2049\nTotal 0",
    );
    fireEvent.click(checked());
    fireEvent.click(verifiedAmount());
    expect(screen.getByRole("button", { name: aCopy })).toBeEnabled();
    fireEvent.change(source, { target: { value: "original" } });
    expect(recognize).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:synthetic-scan");
    expect(createObjectURL).toHaveBeenLastCalledWith(second);
    fireEvent.click(screen.getByRole("button", { name: extract }));
    expect(await screen.findByRole("textbox", { name: resultName })).toHaveValue(
      "Invoice AB-2049\nTotal 15.50",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/readings differ/);
    expect(screen.getByText(/Other image reading.*Corrected scan/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: aCopy })).toBeDisabled();
    expect(recognize.mock.calls.map(([blob]) => blob)).toEqual([first, second]);
    fireEvent.change(source, { target: { value: "corrected" } });
    expect(screen.getByRole("textbox", { name: resultName })).toHaveValue(
      "Invoice AB-2049\nTotal 0",
    );
    expect(screen.getByRole("button", { name: aCopy })).toBeDisabled();
  });

  it("blocks transfer of the other, unreviewed source even when the active source is approved", async () => {
    const recognize = vi
      .fn()
      .mockResolvedValueOnce({ text: "Unverified 999.99", confidence: 99 })
      .mockResolvedValueOnce({ text: "Original ٢٤٫٧٥", confidence: 99 });
    setupComparison(recognize);
    fireEvent.click(screen.getByRole("button", { name: extract }));
    await screen.findByRole("textbox", { name: resultName });
    fireEvent.change(screen.getByRole("combobox", { name: "OCR source image" }), {
      target: { value: "original" },
    });
    fireEvent.click(screen.getByRole("button", { name: extract }));
    await screen.findByRole("textbox", { name: resultName });
    const other = screen.getByText("Unverified 999.99", { exact: true });
    fireEvent.click(screen.getByRole("checkbox", { name: reviewText }));
    fireEvent.click(verifiedAmount());
    expect(fireEvent.copy(other)).toBe(false);
    expect(fireEvent.cut(other)).toBe(false);
    expect(fireEvent.dragStart(other)).toBe(false);
  });

  it("ignores late source results after switching away from an in-flight read", async () => {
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
    setupComparison(recognize);
    fireEvent.click(screen.getByRole("button", { name: extract }));
    const signal = recognize.mock.calls[0][2] as AbortSignal;
    fireEvent.change(screen.getByRole("combobox", { name: "OCR source image" }), {
      target: { value: "original" },
    });
    expect(signal.aborted).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: extract }));
    expect(await screen.findByRole("textbox", { name: resultName })).toHaveValue(fixture.text);
    await act(async () => settle({ text: "AB-2049 TOTAL 0", confidence: 99 }));
    expect(screen.getByRole("textbox", { name: resultName })).toHaveValue(fixture.text);
    expect(screen.queryByText(/Other image reading/)).not.toBeInTheDocument();
  });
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
    expect(button).toBeDisabled();
    fireEvent.click(verifiedAmount());
    expect(button).toBeEnabled();
    fireEvent.change(field, { target: { value: "Verified manually: 15.50" } });
    expect(button).toBeDisabled();
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(checkbox);
    fireEvent.click(verifiedAmount());
    fireEvent.click(button);
    expect(await screen.findByRole("status")).toHaveTextContent("Text copied");
    expect(writeText).toHaveBeenCalledWith("Verified manually: 15.50");
  });

  it("blocks uncertain readings even if the model emits Western digits or no recognizable amount", async () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    setup(vi.fn().mockResolvedValue({ text: "Invoice INV-722 Total 0", confidence: 99 }));
    fireEvent.click(screen.getByRole("button", { name: extract }));
    const editor = await screen.findByRole("textbox", { name: resultName });
    const button = screen.getByRole("button", { name: aCopy });
    fireEvent.click(screen.getByRole("checkbox", { name: reviewText }));
    expect(button).toBeDisabled();
    fireEvent.click(uncertainAmount());
    expect(screen.getByRole("status")).toHaveTextContent(/Copying is blocked/);
    expect(button).toBeDisabled();
    expect(fireEvent.copy(editor)).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.change(editor, { target: { value: "Invoice INV-722 Total ٢٤٫٧٥" } });
    expect(uncertainAmount()).not.toBeChecked();
    expect(verifiedAmount()).not.toBeChecked();
    expect(button).toBeDisabled();
  });

  it("blocks native cut and drag of uncertain text, and reblocks after an edit", async () => {
    setup(vi.fn().mockResolvedValue({ text: "Total 999.99", confidence: 99 }));
    fireEvent.click(screen.getByRole("button", { name: extract }));
    const editor = await screen.findByRole("textbox", { name: resultName });
    fireEvent.click(screen.getByRole("checkbox", { name: reviewText }));
    fireEvent.click(uncertainAmount());
    expect(fireEvent.copy(editor)).toBe(false);
    expect(fireEvent.cut(editor)).toBe(false);
    expect(fireEvent.dragStart(editor)).toBe(false);
    fireEvent.click(verifiedAmount());
    expect(fireEvent.copy(editor)).toBe(true);
    expect(fireEvent.cut(editor)).toBe(true);
    fireEvent.change(editor, { target: { value: "Total ٢٤٫٧٥" } });
    expect(fireEvent.cut(editor)).toBe(false);
    expect(fireEvent.dragStart(editor)).toBe(false);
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

describe("reviewed text export", () => {
  const exportName = "Export reviewed text (.txt)";
  it("blocks missing or uncertain review and sends only the exact manually reviewed text", async () => {
    const exact = "إجمالي INV-722 ٢٤٫٧٥\nAG-583 ١٬٢٣٤٫٥٠\nRef Z-100 ١٢٣٬٤٥٦٫٧٨";
    const exportText = vi.fn().mockResolvedValue(undefined);
    setupComparison(vi.fn().mockResolvedValue(fixture), exportText);
    fireEvent.click(screen.getByRole("button", { name: extract }));
    const field = await screen.findByRole("textbox", { name: resultName });
    const button = screen.getByRole("button", { name: exportName });
    const checked = () => screen.getByRole("checkbox", { name: reviewText });
    expect(button).toBeDisabled();
    fireEvent.click(checked());
    fireEvent.click(uncertainAmount());
    expect(button).toBeDisabled();
    fireEvent.change(field, { target: { value: exact } });
    expect(button).toBeDisabled();
    fireEvent.click(checked());
    fireEvent.click(verifiedAmount());
    expect(button).toBeEnabled();
    await act(async () => fireEvent.click(button));
    expect(exportText).toHaveBeenCalledExactlyOnceWith(exact, exportName, expect.any(AbortSignal));
    fireEvent.change(field, { target: { value: exact + " edited" } });
    expect(button).toBeDisabled();
  });
  it("cannot export even approved text without the original image", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: extract }));
    await screen.findByRole("textbox", { name: resultName });
    fireEvent.click(screen.getByRole("checkbox", { name: reviewText }));
    fireEvent.click(verifiedAmount());
    expect(screen.getByRole("button", { name: exportName })).toBeDisabled();
  });
});

describe("searchable PDF approval gate", () => {
  it("warns in Arabic and keeps the reviewed text export blocked before verification", async () => {
    localStorage.setItem("waraqah.lang", "ar");
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL = vi.fn(() => "blob:review-page");
        static override revokeObjectURL = vi.fn();
      },
    );
    const exportText = vi.fn();
    render(
      <I18nProvider>
        <PageOcrReview
          image={first}
          originalImage={second}
          onClose={vi.fn()}
          recognize={vi.fn().mockResolvedValue({ text: "المبلغ ٢٤٫٧٥ SAR", confidence: 50 })}
          exportText={exportText}
          onReviewedPdfPage={vi.fn()}
        />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "استخراج النص على الجهاز" }));
    await screen.findByRole("textbox", { name: "نص قابل للمراجعة والتصحيح" });
    expect(screen.getByText(/قد يتغير ترتيب السطر المختلط بالعربية والإنجليزية/)).toHaveTextContent(
      "استخدم تصدير النص المُراجع (.txt) أدناه",
    );
    expect(screen.getByRole("button", { name: "تصدير النص المُراجع (.txt)" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "نسخ النص الذي راجعته" })).toBeDisabled();
    expect(exportText).not.toHaveBeenCalled();
  });

  it("requires the same amount gate and a separate visual position review", async () => {
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL = vi.fn(() => "blob:review-page");
        static override revokeObjectURL = vi.fn();
      },
    );
    const onReviewedPdfPage = vi.fn();
    const recognize = vi.fn().mockResolvedValue({
      text: "Total 24.75",
      confidence: 45,
      geometry: {
        sourceText: "Total 24.75",
        words: [
          { text: "Total", confidence: 92, line: 0, box: { x0: 0.1, x1: 0.3, y0: 0.1, y1: 0.2 } },
          { text: "24.75", confidence: 21, line: 0, box: { x0: 0.5, x1: 0.8, y0: 0.1, y1: 0.2 } },
        ],
      },
    });
    render(
      <I18nProvider>
        <PageOcrReview
          image={first}
          originalImage={second}
          onClose={vi.fn()}
          recognize={recognize}
          onReviewedPdfPage={onReviewedPdfPage}
        />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: extract }));
    const text = await screen.findByRole("textbox", { name: resultName });
    fireEvent.change(text, { target: { value: "Total ٢٤٫٧٥" } });
    expect(
      screen.getByText(/PDF readers may reorder or omit part of a mixed Arabic\/English line/),
    ).toHaveTextContent("use Export reviewed text (.txt) below");
    expect(
      screen.getByText(/Compare any copied amount with the original image/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export reviewed text (.txt)" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: reviewText }));
    fireEvent.click(uncertainAmount());
    expect(
      screen.queryByRole("button", { name: "Approve this page for searchable PDF" }),
    ).not.toBeInTheDocument();
    fireEvent.click(verifiedAmount());
    const approve = await screen.findByRole("button", {
      name: "Approve this page for searchable PDF",
    });
    expect(approve).toBeDisabled();
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "I checked the text and position of each word on the image",
      }),
    );
    expect(approve).toBeEnabled();
    fireEvent.change(text, { target: { value: "Total ١٬٢٣٤٫٥٠" } });
    expect(
      screen.queryByRole("button", { name: "Approve this page for searchable PDF" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: reviewText }));
    fireEvent.click(verifiedAmount());
    const approve2 = await screen.findByRole("button", {
      name: "Approve this page for searchable PDF",
    });
    expect(approve2).toBeDisabled();
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "I checked the text and position of each word on the image",
      }),
    );
    fireEvent.click(approve2);
    expect(onReviewedPdfPage).toHaveBeenCalledOnce();
    expect(onReviewedPdfPage.mock.calls[0]![0][1].text).toBe("١٬٢٣٤٫٥٠");
  });
});
