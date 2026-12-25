import { beforeEach, describe, expect, it, vi } from "vitest";
import { canShareFile, shareFile } from "@/lib/pdf";
import { shareFileNative, stageShareFileNative } from "@/lib/native";

const mocks = vi.hoisted(() => ({ native: false, share: vi.fn(), write: vi.fn() }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => mocks.native } }));
vi.mock("@capacitor/share", () => ({ Share: { share: mocks.share } }));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Cache: "CACHE" },
  Filesystem: { writeFile: mocks.write },
}));
beforeEach(() => {
  mocks.native = false;
  mocks.share.mockReset();
  mocks.write.mockReset();
});

describe("native PDF sharing", () => {
  it("offers native sharing even without browser file sharing", async () => {
    mocks.native = true;
    mocks.write.mockResolvedValue({ uri: "file:///cache/document.pdf" });
    mocks.share.mockResolvedValue({});
    const blob = {
      type: "application/pdf",
      arrayBuffer: async () => new Uint8Array([37, 80, 68, 70]).buffer,
    } as Blob;
    expect(canShareFile(blob, "document.pdf")).toBe(true);
    expect(await shareFile(blob, "document.pdf")).toBe("shared");
    expect(mocks.write).toHaveBeenCalledWith(
      expect.objectContaining({
        path: expect.stringMatching(/^shared\/[^/]+\/document\.pdf$/),
        directory: "CACHE",
      }),
    );
    expect(mocks.share).toHaveBeenCalledWith(
      expect.objectContaining({ url: "file:///cache/document.pdf" }),
    );
  });
  it("shares a CSV through the native file sheet", async () => {
    mocks.native = true;
    mocks.write.mockResolvedValue({ uri: "file:///cache/invoices.csv" });
    mocks.share.mockResolvedValue({});
    const blob = {
      type: "text/csv;charset=utf-8",
      arrayBuffer: async () => new TextEncoder().encode("\uFEFFSeller,VAT").buffer,
    } as Blob;
    expect(await shareFile(blob, "invoices.csv")).toBe("shared");
    expect(mocks.write).toHaveBeenCalledWith(
      expect.objectContaining({
        path: expect.stringMatching(/^shared\/[^/]+\/invoices\.csv$/),
        directory: "CACHE",
      }),
    );
    expect(mocks.share).toHaveBeenCalledWith(
      expect.objectContaining({ url: "file:///cache/invoices.csv" }),
    );
  });

  it("keeps two same-name Arabic PDF attachments in distinct locations", async () => {
    mocks.native = true;
    mocks.write.mockImplementation(async ({ path }) => ({
      uri: `file:///cache/${path.split("/").map(encodeURIComponent).join("/")}`,
    }));
    mocks.share.mockResolvedValue({});
    const blob = (contents: string) =>
      ({
        type: "application/pdf",
        arrayBuffer: async () => new TextEncoder().encode(contents).buffer,
      }) as Blob;
    const filename = "فاتورة محلية.pdf";

    await shareFile(blob("%PDF-First"), filename);
    await shareFile(blob("%PDF-Second"), filename);
    const [first, second] = mocks.write.mock.calls.map(([request]) => request);
    expect(first.path).not.toBe(second.path);
    expect(first.path.split("/").at(-1)).toBe(filename);
    expect(second.path.split("/").at(-1)).toBe(filename);
    expect(first.data).toBe(btoa("%PDF-First"));
    expect(second.data).toBe(btoa("%PDF-Second"));
    expect(mocks.share.mock.calls.map(([options]) => options.url)).toEqual(
      expect.arrayContaining(
        [first, second].map(
          ({ path }) => `file:///cache/${path.split("/").map(encodeURIComponent).join("/")}`,
        ),
      ),
    );
    expect(mocks.share.mock.calls.every(([options]) => options.title === filename)).toBe(true);
  });

  it("rejects invalid output paths before touching the native cache", async () => {
    for (const path of [
      "",
      " ",
      "../document.pdf",
      "nested\\document.pdf",
      "broken?file.pdf",
      "bad\nfile.pdf",
      "..",
    ]) {
      await expect(stageShareFileNative({} as Blob, path)).rejects.toThrow(
        "INVALID_SHARE_FILENAME",
      );
    }
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("treats dismissing the native share sheet as cancellation", async () => {
    mocks.share.mockRejectedValue(new Error("Share canceled"));
    expect(await shareFileNative("file:///cache/document.pdf", "Document")).toBe("cancelled");
  });
  it("does not hide real native share errors", async () => {
    mocks.share.mockRejectedValue(new Error("Permission denied"));
    await expect(shareFileNative("file:///cache/document.pdf", "Document")).rejects.toThrow(
      "Permission denied",
    );
  });
});
