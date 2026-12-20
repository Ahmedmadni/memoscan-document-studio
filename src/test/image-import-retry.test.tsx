import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster, toast } from "sonner";
import { ImagePickers } from "@/components/ImagePickers";
import { I18nProvider } from "@/lib/i18n";

afterEach(() => {
  toast.dismiss();
  cleanup();
});

function selectImages(container: HTMLElement, files: File[]) {
  const input = container.querySelector("input[multiple]");
  if (!input) throw new Error("Missing image input");
  fireEvent.change(input, { target: { files } });
}

describe("image import retry", () => {
  it("retries only failed images and clears the alert after success", async () => {
    const good = new File(["good"], "good.png", { type: "image/png" });
    const failed = new File(["failed"], "failed.png", { type: "image/png" });
    const onFiles = vi.fn().mockResolvedValueOnce([failed]).mockResolvedValueOnce([]);
    const { container } = render(
      <I18nProvider>
        <ImagePickers onFiles={onFiles} />
        <Toaster />
      </I18nProvider>,
    );
    selectImages(container, [good, failed]);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "تعذر استيراد بعض الصور. أعد المحاولة أو اختر صورًا أخرى.",
    );
    expect(screen.queryByText("اكتملت إضافة الصفحات إلى المستند.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }));
    await waitFor(() => expect(onFiles).toHaveBeenCalledTimes(2));
    expect(onFiles.mock.calls[1][0]).toEqual([failed]);
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    const completion = await screen.findByText("اكتملت إضافة الصفحات إلى المستند.");
    expect(completion.closest("[aria-live]")).toHaveAttribute("aria-live", "polite");
  });

  it("retains selected images when the callback throws and disables import while pending", async () => {
    const file = new File(["image"], "page.png", { type: "image/png" });
    let finish!: () => void;
    const onFiles = vi
      .fn()
      .mockRejectedValueOnce(new Error("read failed"))
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
    const { container } = render(
      <I18nProvider>
        <ImagePickers onFiles={onFiles} />
      </I18nProvider>,
    );
    selectImages(container, [file]);
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "إعادة المحاولة" }));
    expect(onFiles.mock.calls[1][0]).toEqual([file]);
    expect(screen.getByRole("button", { name: "استيراد صور" })).toBeDisabled();
    finish();
    await waitFor(() => expect(screen.getByRole("button", { name: "استيراد صور" })).toBeEnabled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
