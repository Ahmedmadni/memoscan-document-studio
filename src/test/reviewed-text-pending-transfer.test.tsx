import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageOcrReview } from "@/components/PageOcrReview";
import { I18nProvider } from "@/lib/i18n";

const native = vi.hoisted(() => ({ share: vi.fn(), write: vi.fn(), remove: vi.fn() }));
vi.mock("@capacitor/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@capacitor/core")>();
  return {
    ...actual,
    Capacitor: { ...actual.Capacitor, isNativePlatform: () => true },
  };
});
vi.mock("@capacitor/share", () => ({ Share: { share: native.share } }));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Cache: "CACHE" },
  Filesystem: { writeFile: native.write, deleteFile: native.remove },
}));

const currentText = "Total ٢٤٫٧٥";
const nextText = "Total ١٬٢٣٤٫٥٠";
const fileUri = "file:///cache/reviewed-page.txt";
const name = "Export reviewed text (.txt)";
const currentImage = new Blob(["synthetic corrected"], { type: "image/png" });
const originalImage = new Blob(["synthetic original"], { type: "image/png" });

beforeEach(() => {
  localStorage.setItem("waraqah.lang", "en");
  vi.clearAllMocks();
  native.share.mockResolvedValue({});
  native.remove.mockResolvedValue({});
  vi.stubGlobal("crypto", { randomUUID: () => "synthetic-transfer" });
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL() {
        return "blob:synthetic-review";
      }
      static override revokeObjectURL() {}
    },
  );
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function setup() {
  let release!: (value: { uri: string }) => void;
  const pending = new Promise<{ uri: string }>((resolve) => {
    release = resolve;
  });
  native.write.mockReturnValueOnce(pending);
  const recognize = vi.fn().mockResolvedValue({ text: currentText, confidence: 90 });
  const view = (original: Blob) => (
    <I18nProvider>
      <PageOcrReview
        image={currentImage}
        originalImage={original}
        onClose={vi.fn()}
        recognize={recognize}
      />
    </I18nProvider>
  );
  const rendered = render(view(originalImage));
  fireEvent.click(screen.getByRole("button", { name: "Extract text on device" }));
  const editor = await screen.findByRole("textbox", { name: "Text to review and correct" });
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "I checked the amounts, dates, and references against the original",
    }),
  );
  fireEvent.click(screen.getByRole("radio", { name: /I compared each amount/ }));
  const button = screen.getByRole("button", { name });
  expect(button).toBeEnabled();
  fireEvent.click(button);
  await waitFor(() => expect(native.write).toHaveBeenCalledTimes(1));
  expect(native.share).not.toHaveBeenCalled();
  const data = native.write.mock.calls[0][0].data;
  expect(new TextDecoder().decode(Uint8Array.from(atob(data), (char) => char.charCodeAt(0)))).toBe(
    currentText,
  );
  return { ...rendered, editor, view, release };
}

describe("reviewed native text transfer revision", () => {
  it("shares the exact reviewed UTF-8 file when review remains current", async () => {
    const { release } = await setup();
    await act(async () => release({ uri: fileUri }));
    expect(native.share).toHaveBeenCalledOnce();
    expect(native.share).toHaveBeenCalledWith(expect.objectContaining({ files: [fileUri] }));
    expect(native.remove).not.toHaveBeenCalled();
  });

  it.each(["uncertain", "unchecked", "edited", "source", "reference", "closed"])(
    "does not start native sharing after the review becomes %s during the cache write",
    async (change) => {
      const { release, editor, unmount, rerender, view } = await setup();
      if (change === "uncertain") {
        fireEvent.click(screen.getByRole("radio", { name: /An amount is missing/ }));
        expect(screen.getByRole("button", { name: "Copy reviewed text" })).toBeDisabled();
      } else if (change === "unchecked") {
        fireEvent.click(
          screen.getByRole("checkbox", {
            name: "I checked the amounts, dates, and references against the original",
          }),
        );
      } else if (change === "edited") {
        fireEvent.change(editor, { target: { value: nextText } });
        expect(screen.getByRole("button", { name: "Copy reviewed text" })).toBeDisabled();
      } else if (change === "source") {
        fireEvent.change(screen.getByRole("combobox", { name: "OCR source image" }), {
          target: { value: "original" },
        });
      } else if (change === "reference") {
        rerender(view(new Blob(["new synthetic original"], { type: "image/png" })));
      } else {
        unmount();
      }
      await act(async () => release({ uri: fileUri }));
      expect(native.share).not.toHaveBeenCalled();
      expect(native.remove).toHaveBeenCalledExactlyOnceWith({
        directory: "CACHE",
        path: native.write.mock.calls[0][0].path,
      });
    },
  );

  it("requires a new export request after reapproval and does not share the superseded file", async () => {
    const { release, editor } = await setup();
    fireEvent.change(editor, { target: { value: nextText } });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "I checked the amounts, dates, and references against the original",
      }),
    );
    fireEvent.click(screen.getByRole("radio", { name: /I compared each amount/ }));
    expect(screen.getByRole("button", { name })).toBeDisabled();
    await act(async () => release({ uri: fileUri }));
    expect(native.share).not.toHaveBeenCalled();

    native.write.mockResolvedValueOnce({ uri: "file:///cache/new-review.txt" });
    fireEvent.click(screen.getByRole("button", { name }));
    await waitFor(() => expect(native.share).toHaveBeenCalledTimes(1));
    expect(native.share).toHaveBeenCalledWith(
      expect.objectContaining({ files: ["file:///cache/new-review.txt"] }),
    );
    const data = native.write.mock.calls[1][0].data;
    expect(new TextDecoder().decode(Uint8Array.from(atob(data), (char) => char.charCodeAt(0)))).toBe(
      nextText,
    );
  });

  it("never starts sharing if stale-cache cleanup fails", async () => {
    const { release } = await setup();
    fireEvent.click(screen.getByRole("radio", { name: /An amount is missing/ }));
    native.remove.mockRejectedValueOnce(new Error("synthetic cache cleanup failure"));
    await act(async () => release({ uri: fileUri }));
    expect(native.remove).toHaveBeenCalledOnce();
    expect(native.share).not.toHaveBeenCalled();
  });
});
