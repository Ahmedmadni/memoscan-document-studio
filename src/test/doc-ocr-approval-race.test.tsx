import "fake-indexeddb/auto";
import { Blob as NodeBlob } from "node:buffer";
import { createHash } from "node:crypto";
import { jsPDF } from "jspdf";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route } from "@/routes/doc.$id";
import { I18nProvider } from "@/lib/i18n";
import { defaultSettings } from "@/lib/imaging";
import { getDoc, getPages, savePageEdits, type PageRecord } from "@/lib/db";
import { recognizeAppPage } from "@/lib/app-local-ocr";
import { sha256 } from "@/lib/sha256";
import { downloadBlob, exportPdf, setPendingSignPdf } from "@/lib/pdf";
import { buildPage, renderOutputs } from "@/lib/pages";
import { PendingDeletes } from "@/lib/pendingDeletes";
import { PAGE_A_JPEG, PAGE_B_JPEG, PAGE_C_JPEG } from "./fixtures";

const nativeShare = vi.hoisted(() => ({ active: false, write: vi.fn(), share: vi.fn() }));
vi.mock("@capacitor/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@capacitor/core")>();
  return {
    ...actual,
    Capacitor: { ...actual.Capacitor, isNativePlatform: () => nativeShare.active },
  };
});
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Cache: "CACHE" },
  Filesystem: { writeFile: nativeShare.write },
}));
vi.mock("@capacitor/share", () => ({ Share: { share: nativeShare.share } }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({
    options,
    useParams: () => ({ id: "synthetic-doc" }),
  }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useNavigate: () => vi.fn(),
}));
vi.mock("@/components/AppHeader", () => ({ AppHeader: () => null }));
vi.mock("@/components/ImagePickers", () => ({ ImagePickers: () => null }));
vi.mock("@/components/PageEditor", () => ({
  PageEditor: ({
    onSave,
    onApplyAll,
    onClose,
    page,
  }: Parameters<typeof import("@/components/PageEditor").PageEditor>[0]) => (
    <div role="dialog" aria-label="Synthetic editor boundary">
      <button onClick={() => void onSave({ ...page.settings, rotation: 90 }).then(onClose)}>
        Save synthetic page edit
      </button>
      <button onClick={onClose}>Cancel synthetic editor</button>
      <button onClick={() => void onApplyAll?.("bw").then(onClose)}>
        Apply synthetic filter to all
      </button>
    </div>
  ),
}));
vi.mock("@/components/InvoiceQrReader", () => ({ InvoiceQrReader: () => null }));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  getDoc: vi.fn(),
  getPages: vi.fn(),
  savePageEdits: vi.fn(),
}));
vi.mock("@/lib/pages", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pages")>()),
  buildPage: vi.fn(),
  renderOutputs: vi.fn(),
}));
vi.mock("@/lib/app-local-ocr", () => ({
  LOCAL_OCR_REVIEW: true,
  OCR_ASSETS_UNAVAILABLE: "OCR_ASSETS_UNAVAILABLE",
  recognizeAppPage: vi.fn(),
}));
vi.mock("@/lib/sha256", () => ({ sha256: vi.fn() }));
vi.mock("@/lib/pdf", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pdf")>()),
  exportPdf: vi.fn(),
  downloadBlob: vi.fn(),
  setPendingSignPdf: vi.fn(),
}));

const build = () => screen.getByRole("button", { name: "Build searchable PDF (experimental)" });
const approve = () => screen.getByRole("button", { name: "Approve this page for searchable PDF" });
const status = (count: number) => screen.getByText(`Pages approved in this session: ${count}/1`);
const hash = "a".repeat(64);
let storedPages: PageRecord[];
function syntheticBlob(bytes: number[]) {
  const blob = new Blob([new Uint8Array(bytes)], { type: "image/jpeg" });
  Object.defineProperty(blob, "arrayBuffer", {
    value: async () => new Uint8Array(bytes).buffer,
  });
  return blob;
}

const fixture = {
  text: "Total 24.75",
  confidence: 97,
  geometry: {
    sourceText: "Total 24.75",
    words: [
      { text: "Total", confidence: 97, line: 0, box: { x0: 0.1, x1: 0.3, y0: 0.1, y1: 0.2 } },
      { text: "24.75", confidence: 97, line: 0, box: { x0: 0.5, x1: 0.8, y0: 0.1, y1: 0.2 } },
    ],
  },
};
function deferred() {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  nativeShare.active = false;
  localStorage.setItem("waraqah.lang", "en");
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL() {
        return "blob:synthetic-page";
      }
      static override revokeObjectURL() {}
    },
  );
  const processed = syntheticBlob([1, 2, 3]);
  const page: PageRecord = {
    id: "synthetic-page",
    docId: "synthetic-doc",
    original: processed,
    processed,
    thumb: PAGE_A_JPEG,
    width: 64,
    height: 64,
    settings: defaultSettings(),
    autoDetected: false,
    createdAt: 1,
  };
  vi.mocked(getDoc).mockResolvedValue({
    id: page.docId,
    name: "Synthetic invoice",
    createdAt: 1,
    updatedAt: 1,
    pageIds: [page.id],
  });
  storedPages = [page];
  vi.mocked(getPages).mockImplementation(async () => storedPages);
  vi.mocked(savePageEdits).mockImplementation(async (_docId, pages) => {
    storedPages = storedPages.map((p) => pages.find((next) => next.id === p.id) ?? p);
  });
  vi.mocked(buildPage).mockImplementation(async (_docId, original) => ({
    ...page,
    original,
    processed: syntheticBlob([1, 2, 3]),
  }));
  vi.mocked(renderOutputs).mockResolvedValue({
    processed: syntheticBlob([1, 2, 3]),
    thumb: page.thumb,
    width: page.width,
    height: page.height,
  });
  vi.mocked(recognizeAppPage).mockResolvedValue(fixture);
  vi.mocked(sha256).mockResolvedValue(hash);
  vi.mocked(exportPdf).mockResolvedValue(new Blob(["pdf"], { type: "application/pdf" }));
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
async function setup() {
  const DocPage = Route.options.component!;
  render(
    <I18nProvider>
      <DocPage />
    </I18nProvider>,
  );
  await screen.findByRole("button", { name: "Page options 1" });
  expect(build()).toBeDisabled();
}
async function openReview(index = 1) {
  const menu = screen.getByRole("button", { name: `Page options ${index}` });
  fireEvent.keyDown(menu, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Extract text for review" }));
  await screen.findByRole("dialog");
  fireEvent.click(screen.getByRole("button", { name: "Extract text on device" }));
  return screen.findByRole("textbox", { name: "Text to review and correct" });
}
async function approveText(text: string) {
  const editor = screen.getByRole("textbox", { name: "Text to review and correct" });
  fireEvent.change(editor, { target: { value: text } });
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "I checked the amounts, dates, and references against the original",
    }),
  );
  fireEvent.click(screen.getByRole("radio", { name: /I compared each amount/ }));
  fireEvent.click(
    await screen.findByRole("checkbox", {
      name: "I checked the text and position of each word on the image",
    }),
  );
  fireEvent.click(approve());
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
}
describe("document searchable-PDF approval", () => {
  it("allows a normal approval, invalidates it on reopen, and requires a new approval", async () => {
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(build()).toBeEnabled());
    expect(status(1)).toBeInTheDocument();
    fireEvent.click(build());
    await screen.findByText(/PDF ready/);
    await openReview();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(build()).toBeDisabled();
    expect(status(0)).toBeInTheDocument();
    expect(screen.queryByText(/PDF ready/)).not.toBeInTheDocument();
    await openReview();
    await approveText("Total ١٬٢٣٤٫٥٠");
    await waitFor(() => expect(build()).toBeEnabled());
    expect(status(1)).toBeInTheDocument();
  });

  it("does not restore an obsolete approval after reopening and marking an amount uncertain", async () => {
    const old = deferred();
    vi.mocked(sha256).mockReturnValueOnce(old.promise);
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(sha256).toHaveBeenCalledTimes(1));
    expect(build()).toBeDisabled();
    const editor = await openReview();
    fireEvent.change(editor, { target: { value: "Total ٩٩٩٫٩٩" } });
    fireEvent.click(screen.getByRole("radio", { name: /An amount is missing/ }));
    expect(screen.getByRole("button", { name: "Copy reviewed text" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await act(async () => old.resolve(hash));
    expect(build()).toBeDisabled();
    expect(status(0)).toBeInTheDocument();
    expect(exportPdf).not.toHaveBeenCalled();
  });

  it("does not let a slow older approval overwrite the latest approved amount", async () => {
    const old = deferred();
    vi.mocked(sha256).mockReturnValueOnce(old.promise);
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(sha256).toHaveBeenCalledTimes(1));
    await openReview();
    await approveText("Total ١٬٢٣٤٫٥٠");
    await waitFor(() => expect(build()).toBeEnabled());
    await act(async () => old.resolve(hash));
    fireEvent.click(build());
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    expect(
      vi
        .mocked(exportPdf)
        .mock.calls[0][1].reviewedWords?.get("synthetic-page")
        ?.map((w) => w.text),
    ).toEqual(["Total", "١٬٢٣٤٫٥٠"]);
  });
});

async function replacePage() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Page options 1" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Replace" }));
  const input = document.querySelector<HTMLInputElement>('input[type="file"][hidden]')!;
  const replacementText = "different original amount 999.99 outside crop";
  const replacement = new File([replacementText], "replacement.jpg", { type: "image/jpeg" });
  Object.defineProperty(replacement, "arrayBuffer", {
    value: async () => new TextEncoder().encode(replacementText).buffer,
  });
  fireEvent.change(input, { target: { files: [replacement] } });
  await waitFor(() => expect(savePageEdits).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByRole("button", { name: "Page options 1" })).toBeEnabled());
  return replacement;
}

describe("document image mutations invalidate OCR approval", () => {
  it("rejects a replaced original even when the processed pixels have the same actual SHA-256", async () => {
    vi.mocked(sha256).mockImplementation(async (bytes) =>
      createHash("sha256").update(bytes).digest("hex"),
    );
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(build()).toBeEnabled());
    const before = storedPages[0];
    const replacement = await replacePage();
    expect(storedPages[0].original).toBe(replacement);
    expect(storedPages[0].original).not.toBe(before.original);
    expect(
      createHash("sha256")
        .update(new Uint8Array(await storedPages[0].processed.arrayBuffer()))
        .digest("hex"),
    ).toBe(
      createHash("sha256")
        .update(new Uint8Array(await before.processed.arrayBuffer()))
        .digest("hex"),
    );
    // Exercise the actual exporter boundary if the stale approval can still reach it.
    if (!(build() as HTMLButtonElement).disabled) {
      fireEvent.click(build());
      await waitFor(() => expect(exportPdf).toHaveBeenCalled());
    }
    expect(exportPdf).not.toHaveBeenCalled();
    expect(build()).toBeDisabled();
    expect(status(0)).toBeInTheDocument();
  });

  it("keeps the other page approved and requires fresh review only for the replacement", async () => {
    storedPages.push({ ...storedPages[0], id: "second-page" });
    vi.mocked(getDoc).mockResolvedValue({
      id: "synthetic-doc",
      name: "Synthetic invoice",
      createdAt: 1,
      updatedAt: 1,
      pageIds: storedPages.map((page) => page.id),
    });
    await setup();
    await openReview(1);
    await approveText("Total ٢٤٫٧٥");
    await screen.findByText("Pages approved in this session: 1/2");
    await openReview(2);
    await approveText("Total ١٬٢٣٤٫٥٠");
    await waitFor(() => expect(build()).toBeEnabled());
    await replacePage();
    expect(build()).toBeDisabled();
    expect(screen.getByText("Pages approved in this session: 1/2")).toBeInTheDocument();
    await openReview(1);
    await approveText("Total ٩٩٩٫٩٩");
    await waitFor(() => expect(build()).toBeEnabled());
    fireEvent.click(build());
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    const reviewedWords = vi.mocked(exportPdf).mock.calls[0][1].reviewedWords;
    expect(reviewedWords?.get("synthetic-page")?.map((word) => word.text)).toEqual([
      "Total",
      "٩٩٩٫٩٩",
    ]);
    expect(reviewedWords?.get("second-page")?.map((word) => word.text)).toEqual([
      "Total",
      "١٬٢٣٤٫٥٠",
    ]);
  });

  it("retains the existing approval if the replacement does not commit", async () => {
    vi.mocked(savePageEdits).mockRejectedValueOnce(new Error("synthetic storage failure"));
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(build()).toBeEnabled());
    const original = storedPages[0].original;
    await replacePage();
    expect(storedPages[0].original).toBe(original);
    expect(status(1)).toBeInTheDocument();
    expect(build()).toBeEnabled();
  });

  it("discards an in-flight approval if the page is replaced before hashing completes", async () => {
    const old = deferred();
    vi.mocked(sha256).mockReturnValueOnce(old.promise);
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(sha256).toHaveBeenCalledTimes(1));
    await replacePage();
    await act(async () => old.resolve(hash));
    expect(build()).toBeDisabled();
    expect(status(0)).toBeInTheDocument();
  });

  it("invalidates approval after a successful quick filter", async () => {
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(build()).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Magic Color" }));
    await waitFor(() => expect(savePageEdits).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Page options 1" })).toBeEnabled(),
    );
    expect(build()).toBeDisabled();
    expect(status(0)).toBeInTheDocument();
  });

  it.each(["Save synthetic page edit", "Apply synthetic filter to all"])(
    "invalidates approval after editor action %s",
    async (action) => {
      await setup();
      await openReview();
      await approveText("Total ٢٤٫٧٥");
      await waitFor(() => expect(build()).toBeEnabled());
      fireEvent.click(screen.getByRole("button", { name: "Edit 1" }));
      fireEvent.click(await screen.findByRole("button", { name: action }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(savePageEdits).toHaveBeenCalled();
      expect(build()).toBeDisabled();
      expect(status(0)).toBeInTheDocument();
    },
  );
});

function deferredPdf() {
  let resolve!: (value: Blob) => void;
  const promise = new Promise<Blob>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const createImagePdf = () => screen.getByRole("button", { name: "Create PDF" });
const layoutSelect = () => screen.getByRole("combobox", { name: "Export layout" });

describe("document PDF export snapshot", () => {
  it("never exposes a late searchable PDF after switching to image-only ID card layout", async () => {
    const pending = deferredPdf();
    vi.mocked(exportPdf).mockReturnValueOnce(pending.promise);
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(build()).toBeEnabled());
    fireEvent.click(build());
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    expect(
      vi.mocked(exportPdf).mock.calls[0][1].reviewedWords?.get("synthetic-page")?.[1].text,
    ).toBe("٢٤٫٧٥");
    expect(vi.mocked(exportPdf).mock.calls[0][1].layout).toBe("standard");
    fireEvent.change(layoutSelect(), { target: { value: "id-card" } });
    expect(
      screen.queryByRole("button", { name: "Build searchable PDF (experimental)" }),
    ).not.toBeInTheDocument();
    const obsolete = new Blob(["synthetic standard searchable PDF with reviewed text"], {
      type: "application/pdf",
    });
    await act(async () => pending.resolve(obsolete));
    const staleDownload = screen.queryByRole("button", { name: "Download" });
    if (staleDownload) fireEvent.click(staleDownload);
    expect(downloadBlob).not.toHaveBeenCalled();
    expect(screen.queryByText(/PDF ready/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
    // A fresh image export for the selected layout is still available.
    fireEvent.click(createImagePdf());
    await screen.findByText(/PDF ready/);
    expect(vi.mocked(exportPdf).mock.calls[1][1].layout).toBe("id-card");
    expect(vi.mocked(exportPdf).mock.calls[1][1].reviewedWords).toBeUndefined();
  });

  it("does not publish a searchable PDF built before the requested watermark changed", async () => {
    const pending = deferredPdf();
    vi.mocked(exportPdf).mockReturnValueOnce(pending.promise);
    await setup();
    await openReview();
    await approveText("Total ١٬٢٣٤٫٥٠");
    await waitFor(() => expect(build()).toBeEnabled());
    fireEvent.click(build());
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    expect(vi.mocked(exportPdf).mock.calls[0][1].watermarkText).toBe("");
    fireEvent.click(screen.getByText("More options"));
    fireEvent.change(screen.getByLabelText("Watermark text (optional)"), {
      target: { value: "REVIEWED" },
    });
    await act(async () =>
      pending.resolve(new Blob(["old unwatermarked PDF"], { type: "application/pdf" })),
    );
    expect(screen.queryByText(/PDF ready/)).not.toBeInTheDocument();
    expect(build()).toBeEnabled();
    expect(status(1)).toBeInTheDocument();
    fireEvent.click(build());
    await screen.findByText(/PDF ready/);
    const fresh = vi.mocked(exportPdf).mock.calls[1][1];
    expect(fresh.watermarkText).toBe("REVIEWED");
    expect(fresh.reviewedWords?.get("synthetic-page")?.[1].text).toBe("١٬٢٣٤٫٥٠");
  });

  it("does not call the exporter if the layout changed during the approval hash check", async () => {
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(build()).toBeEnabled());
    const pendingHash = deferred();
    vi.mocked(sha256).mockReturnValueOnce(pendingHash.promise);
    fireEvent.click(build());
    await waitFor(() => expect(sha256).toHaveBeenCalledTimes(2));
    fireEvent.change(layoutSelect(), { target: { value: "id-card" } });
    await act(async () => pendingHash.resolve(hash));
    expect(exportPdf).not.toHaveBeenCalled();
    expect(screen.queryByText(/PDF ready/)).not.toBeInTheDocument();
    expect(createImagePdf()).toBeEnabled();
  });

  it("does not expose a stale image-only PDF after the size was changed", async () => {
    const pending = deferredPdf();
    vi.mocked(exportPdf).mockReturnValueOnce(pending.promise);
    await setup();
    fireEvent.click(createImagePdf());
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    expect(vi.mocked(exportPdf).mock.calls[0][1].pageSize).toBe("fit");
    fireEvent.change(screen.getByRole("combobox", { name: "Page size" }), {
      target: { value: "a4" },
    });
    await act(async () => pending.resolve(new Blob(["old-size PDF"], { type: "application/pdf" })));
    expect(screen.queryByText(/PDF ready/)).not.toBeInTheDocument();
    fireEvent.click(createImagePdf());
    await screen.findByText(/PDF ready/);
    expect(vi.mocked(exportPdf).mock.calls[1][1].pageSize).toBe("a4");
  });

  it("withdraws the prior searchable download as soon as an image-only export is requested", async () => {
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(build()).toBeEnabled());
    fireEvent.click(build());
    await screen.findByText(/PDF ready/);
    const pending = deferredPdf();
    vi.mocked(exportPdf).mockReturnValueOnce(pending.promise);
    fireEvent.click(createImagePdf());
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(2));
    expect(vi.mocked(exportPdf).mock.calls[1][1].reviewedWords).toBeUndefined();
    expect(screen.queryByRole("button", { name: "Download" })).not.toBeInTheDocument();
    await act(async () =>
      pending.resolve(new Blob(["new image-only PDF"], { type: "application/pdf" })),
    );
    await screen.findByText(/PDF ready/);
    expect(screen.getByRole("button", { name: "Download" })).toBeEnabled();
  });

  it("still rejects a mismatched image hash even when the export settings have not changed", async () => {
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(build()).toBeEnabled());
    vi.mocked(sha256).mockResolvedValueOnce("b".repeat(64));
    fireEvent.click(build());
    await waitFor(() => expect(status(0)).toBeInTheDocument());
    expect(build()).toBeDisabled();
    expect(exportPdf).not.toHaveBeenCalled();
  });

  it("does not hand an obsolete PDF to signing if layout changes while the document is building", async () => {
    const pending = deferredPdf();
    vi.mocked(exportPdf).mockReturnValueOnce(pending.promise);
    await setup();
    fireEvent.click(screen.getByRole("button", { name: "Sign this PDF" }));
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    fireEvent.change(layoutSelect(), { target: { value: "id-card" } });
    await act(async () =>
      pending.resolve(new Blob(["old-layout PDF"], { type: "application/pdf" })),
    );
    await waitFor(() => expect(createImagePdf()).toBeEnabled());
    expect(setPendingSignPdf).not.toHaveBeenCalled();
  });
});

async function openSnapshot() {
  const DocPage = Route.options.component!;
  render(
    <I18nProvider>
      <DocPage />
    </I18nProvider>,
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Page options 1" }) ?? screen.queryByRole("alert"),
    ).not.toBeNull(),
  );
}
describe("document export requires the complete owned page snapshot", () => {
  async function approveTwoPages() {
    storedPages.push({ ...storedPages[0], id: "second-page" });
    vi.mocked(getDoc).mockResolvedValue({
      id: "synthetic-doc",
      name: "Synthetic invoice",
      createdAt: 1,
      updatedAt: 1,
      pageIds: storedPages.map((page) => page.id),
    });
    vi.mocked(getPages).mockImplementation(async (doc) =>
      doc.pageIds.map((id) => storedPages.find((page) => page.id === id)!),
    );
    await setup();
    await openReview(1);
    await approveText("Total ٢٤٫٧٥");
    await openReview(2);
    await approveText("Total ١٬٢٣٤٫٥٠");
    await waitFor(() => expect(build()).toBeEnabled());
  }

  async function moveFirstLater() {
    fireEvent.keyDown(screen.getByRole("button", { name: "Page options 1" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Move later/ }));
    await waitFor(() => expect(getPages).toHaveBeenCalledTimes(2));
  }

  it("preserves approved pages and exports the new order on a successful reorder", async () => {
    await approveTwoPages();
    await moveFirstLater();
    await waitFor(() => expect(build()).toBeEnabled());
    expect(screen.getByText("Pages approved in this session: 2/2")).toBeInTheDocument();
    fireEvent.click(build());
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    expect(vi.mocked(exportPdf).mock.calls[0][0].map((page) => page.id)).toEqual([
      "second-page",
      "synthetic-page",
    ]);
  });

  it("does not export the old order when a committed reorder's follow-up page read fails", async () => {
    await approveTwoPages();
    vi.mocked(getPages).mockRejectedValueOnce(new Error("synthetic post-commit read failure"));
    await moveFirstLater();
    const db = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
    expect((await db.getDoc("synthetic-doc"))?.pageIds).toEqual(["second-page", "synthetic-page"]);
    if (screen.queryByRole("button", { name: "Build searchable PDF (experimental)" })) {
      await waitFor(() => expect(build()).toBeEnabled());
      fireEvent.click(build());
      await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    }
    expect(exportPdf).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Not all document pages are available");
  });

  it("blocks partial export after a real IndexedDB deletion between document and page reads", async () => {
    const db = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
    const actualBlob = new NodeBlob([new Uint8Array([1, 2, 3])], {
      type: "image/jpeg",
    }) as unknown as Blob;
    const first = {
      ...storedPages[0],
      id: "snapshot-live",
      original: actualBlob,
      processed: actualBlob,
    };
    const second = { ...first, id: "snapshot-deleted" };
    await db.putDoc({
      id: "synthetic-doc",
      name: "Synthetic two-page document",
      createdAt: 1,
      updatedAt: 1,
      pageIds: [],
    });
    await db.appendPage(first);
    await db.appendPage(second);
    const snapshot = (await db.getDoc("synthetic-doc"))!;
    expect(snapshot.pageIds).toEqual(["snapshot-live", "snapshot-deleted"]);
    // Another session commits a normal page deletion after the first document read.
    const deletions = new PendingDeletes();
    await deletions.remove(snapshot.id, second.id);
    expect(await deletions.finalize(second.id)).toBe(true);
    await deletions.dispose();
    const partial = await db.getPages(snapshot);
    expect(partial.map((page) => page.id)).toEqual(["snapshot-live"]);
    expect((await db.getDoc(snapshot.id))!.pageIds).toEqual(["snapshot-live"]);
    // Feed the exact inconsistent two-read snapshot to the actual route.
    vi.mocked(getDoc).mockResolvedValue(snapshot);
    vi.mocked(getPages).mockResolvedValue(partial);
    await openSnapshot();
    if (screen.queryByRole("button", { name: "Page options 1" })) {
      await openReview();
      await approveText("Total ٢٤٫٧٥");
      await waitFor(() => expect(build()).toBeEnabled());
      fireEvent.click(build());
      await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    }
    expect(exportPdf).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Build searchable PDF (experimental)" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create PDF" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign this PDF" })).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Not all document pages are available");

    // A fresh coherent view can be exported after manual review; it does not silently omit a page.
    vi.mocked(getDoc).mockResolvedValue((await db.getDoc(snapshot.id))!);
    vi.mocked(getPages).mockResolvedValue(await db.getPages((await db.getDoc(snapshot.id))!));
    fireEvent.click(screen.getByRole("button", { name: "Reload document" }));
    await screen.findByRole("button", { name: "Page options 1" });
    expect(build()).toBeDisabled();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(build()).toBeEnabled());
    expect(screen.getByText("Pages approved in this session: 1/1")).toBeInTheDocument();
    fireEvent.click(build());
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    expect(vi.mocked(exportPdf).mock.calls[0][0].map((page) => page.id)).toEqual(["snapshot-live"]);
  });

  it("blocks image-only export and signing when the page record belongs to a different document", async () => {
    const db = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
    const actualBlob = new NodeBlob([new Uint8Array([7, 8, 9])], {
      type: "image/jpeg",
    }) as unknown as Blob;
    const foreign = {
      ...storedPages[0],
      id: "snapshot-foreign",
      docId: "foreign-doc",
      original: actualBlob,
      processed: actualBlob,
    };
    await db.putPage(foreign);
    const wrongDoc = {
      id: "synthetic-doc",
      name: "Synthetic wrong owner",
      createdAt: 1,
      updatedAt: 1,
      pageIds: [foreign.id],
    };
    await db.putDoc(wrongDoc);
    const wrongPages = await db.getPages(wrongDoc);
    expect(wrongPages[0].docId).toBe("foreign-doc");
    vi.mocked(getDoc).mockResolvedValue(wrongDoc);
    vi.mocked(getPages).mockResolvedValue(wrongPages);
    await openSnapshot();
    if (screen.queryByRole("button", { name: "Create PDF" })) {
      fireEvent.click(createImagePdf());
      await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    }
    expect(exportPdf).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Create PDF" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Sign this PDF" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Page options 1" })).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Not all document pages are available");
  });
});

describe("approval is bound to both reference and corrected image bytes", () => {
  function imageBlob(dataUrl: string) {
    return new NodeBlob([Buffer.from(dataUrl.split(",")[1], "base64")], {
      type: "image/jpeg",
    }) as unknown as Blob;
  }
  async function digest(blob: Blob) {
    return createHash("sha256")
      .update(new Uint8Array(await blob.arrayBuffer()))
      .digest("hex");
  }
  async function seedActualPage() {
    const db = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
    const page = {
      ...storedPages[0],
      id: "reference-binding-page",
      original: imageBlob(PAGE_A_JPEG),
      processed: imageBlob(PAGE_C_JPEG),
    };
    await db.putDoc({
      id: "synthetic-doc",
      name: "Synthetic invoice",
      createdAt: 1,
      updatedAt: 1,
      pageIds: [],
    });
    await db.appendPage(page);
    vi.mocked(getDoc).mockImplementation(db.getDoc);
    vi.mocked(getPages).mockImplementation(db.getPages);
    vi.mocked(sha256).mockImplementation(async (bytes) =>
      createHash("sha256").update(bytes).digest("hex"),
    );
    return { db, page };
  }

  async function renameAndReload() {
    const name = screen.getByRole("textbox", { name: "Document name" });
    fireEvent.change(name, { target: { value: "Renamed invoice" } });
    fireEvent.blur(name);
    await waitFor(() => expect(getPages).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Page options 1" })).toBeEnabled(),
    );
  }

  it("rejects an old approval after another session changes only the source photo and a rename reloads storage", async () => {
    const { db, page } = await seedActualPage();
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(build()).toBeEnabled());
    const changed = {
      ...page,
      original: imageBlob(PAGE_B_JPEG),
      processed: imageBlob(PAGE_C_JPEG),
    };
    // Normal committed page update in an independent context, not the current
    // editor's explicit invalidation path from #38.
    await db.savePageEdits(page.docId, [changed]);
    const reloaded = (await db.getPage(page.id))!;
    expect(await digest(reloaded.processed)).toBe(await digest(page.processed));
    expect(await digest(reloaded.original)).not.toBe(await digest(page.original));
    await renameAndReload();
    if (!(build() as HTMLButtonElement).disabled) {
      fireEvent.click(build());
      await waitFor(() =>
        expect(
          vi.mocked(exportPdf).mock.calls.length > 0 ||
            !!screen.queryByText("Pages approved in this session: 0/1"),
        ).toBe(true),
      );
    }
    expect(exportPdf).not.toHaveBeenCalled();
    expect(build()).toBeDisabled();
    expect(status(0)).toBeInTheDocument();
    await openReview();
    await approveText("Total ١٬٢٣٤٫٥٠");
    await waitFor(() => expect(build()).toBeEnabled());
    fireEvent.click(build());
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    expect(vi.mocked(exportPdf).mock.calls[0][1].reviewedWords?.get(page.id)?.[1].text).toBe(
      "١٬٢٣٤٫٥٠",
    );
  });

  it("blocks and revokes approval if the reviewed original can no longer be read", async () => {
    const reference = imageBlob(PAGE_A_JPEG);
    storedPages[0].original = reference;
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(build()).toBeEnabled());
    vi.spyOn(reference, "arrayBuffer").mockRejectedValueOnce(
      new Error("synthetic unreadable original"),
    );
    fireEvent.click(build());
    await waitFor(() =>
      expect(
        vi.mocked(exportPdf).mock.calls.length > 0 ||
          !!screen.queryByText("Pages approved in this session: 0/1"),
      ).toBe(true),
    );
    expect(exportPdf).not.toHaveBeenCalled();
    expect(build()).toBeDisabled();
    expect(status(0)).toBeInTheDocument();
  });

  it("retains a valid approval over an IndexedDB reread with identical original and corrected bytes", async () => {
    const { page } = await seedActualPage();
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(build()).toBeEnabled());
    await renameAndReload();
    expect(build()).toBeEnabled();
    expect(status(1)).toBeInTheDocument();
    fireEvent.click(build());
    await waitFor(() => expect(exportPdf).toHaveBeenCalledTimes(1));
    expect(vi.mocked(exportPdf).mock.calls[0][1].reviewedWords?.get(page.id)?.[1].text).toBe(
      "٢٤٫٧٥",
    );
  });
});

describe("document transfers while an editor save is pending", () => {
  it.each(["Save synthetic page edit", "Apply synthetic filter to all"])(
    "withholds the previously approved PDF while %s is waiting to reload",
    async (action) => {
      await setup();
      await openReview();
      await approveText("Total ٢٤٫٧٥");
      await waitFor(() => expect(build()).toBeEnabled());
      fireEvent.click(build());
      await screen.findByText(/PDF ready/);
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const previous = storedPages[0];
      vi.mocked(savePageEdits).mockImplementationOnce(async (_docId, pages) => {
        storedPages = pages;
        await pending;
      });
      fireEvent.click(screen.getByRole("button", { name: "Edit 1" }));
      fireEvent.click(await screen.findByRole("button", { name: action }));
      await waitFor(() => expect(savePageEdits).toHaveBeenCalledTimes(1));
      if (action === "Save synthetic page edit") {
        expect(storedPages[0].settings.rotation).toBe(90);
      } else {
        expect(storedPages[0].settings.filter).toBe("bw");
      }
      expect(storedPages[0]).not.toBe(previous);
      // The base editor allowed Cancel during save.
      // Simulate closing its overlay before the committed edit returns to the route.
      fireEvent.click(screen.getByRole("button", { name: "Cancel synthetic editor" }));
      try {
        const download = screen.queryByRole("button", { name: "Download" });
        if (download && !(download as HTMLButtonElement).disabled) {
          fireEvent.click(download);
        }
        expect(downloadBlob).not.toHaveBeenCalled();
        expect(build()).toBeDisabled();
        expect(createImagePdf()).toBeDisabled();
        expect(screen.getByRole("button", { name: "Sign this PDF" })).toBeDisabled();
        expect(screen.queryByRole("button", { name: "Share" })).not.toBeInTheDocument();
        expect(screen.queryByText(/PDF ready/)).not.toBeInTheDocument();
      } finally {
        await act(async () => release());
      }
      await waitFor(() => expect(build()).toBeDisabled());
      expect(status(0)).toBeInTheDocument();
    },
  );
});

describe("document native PDF share revision", () => {
  const oldUri = "file:///cache/old-reviewed.pdf";

  async function startShare() {
    nativeShare.active = true;
    let release!: (value: { uri: string }) => void;
    nativeShare.write.mockReturnValueOnce(
      new Promise<{ uri: string }>((resolve) => {
        release = resolve;
      }),
    );
    nativeShare.share.mockResolvedValue({});
    const syntheticPdf = new jsPDF();
    syntheticPdf.text("Synthetic reviewed invoice", 10, 10);
    const pdfBytes = new Uint8Array(syntheticPdf.output("arraybuffer"));
    vi.mocked(exportPdf).mockResolvedValueOnce(
      new NodeBlob([pdfBytes], { type: "application/pdf" }) as unknown as Blob,
    );
    await setup();
    await openReview();
    await approveText("Total ٢٤٫٧٥");
    await waitFor(() => expect(build()).toBeEnabled());
    fireEvent.click(build());
    await screen.findByText(/PDF ready/);
    const reviewed = vi.mocked(exportPdf).mock.calls[0][1].reviewedWords;
    expect(reviewed?.get("synthetic-page")?.[1].text).toBe("٢٤٫٧٥");
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() => expect(nativeShare.write).toHaveBeenCalledTimes(1));
    const data = nativeShare.write.mock.calls[0][0].data;
    expect(Uint8Array.from(atob(data), (char) => char.charCodeAt(0))).toEqual(pdfBytes);
    expect(nativeShare.share).not.toHaveBeenCalled();
    return release;
  }

  it("shares the exact cached PDF when its approved revision is current", async () => {
    const release = await startShare();
    const share = screen.getByRole("button", { name: "Share" });
    expect(share).toBeDisabled();
    fireEvent.click(share);
    expect(nativeShare.write).toHaveBeenCalledTimes(1);
    await act(async () => release({ uri: oldUri }));
    expect(nativeShare.share).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ url: oldUri }),
    );
  });

  it.each(["uncertain", "layout", "replace", "closed"])(
    "withholds the old PDF when the document becomes %s during native cache write",
    async (change) => {
      const release = await startShare();
      if (change === "uncertain") {
        await openReview();
        fireEvent.click(screen.getByRole("radio", { name: /An amount is missing/ }));
        expect(screen.getByRole("button", { name: "Copy reviewed text" })).toBeDisabled();
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(build()).toBeDisabled();
      } else if (change === "layout") {
        fireEvent.change(layoutSelect(), { target: { value: "id-card" } });
      } else if (change === "replace") {
        await replacePage();
        expect(build()).toBeDisabled();
      } else {
        cleanup();
      }
      expect(screen.queryByText(/PDF ready/)).not.toBeInTheDocument();
      await act(async () => release({ uri: oldUri }));
      expect(nativeShare.share).not.toHaveBeenCalled();
    },
  );

  it("requires a new share request for the reapproved PDF", async () => {
    const release = await startShare();
    await openReview();
    await approveText("Total ١٬٢٣٤٫٥٠");
    await waitFor(() => expect(build()).toBeEnabled());
    const syntheticPdf = new jsPDF();
    syntheticPdf.text("Synthetic reapproved invoice", 10, 10);
    const pdfBytes = new Uint8Array(syntheticPdf.output("arraybuffer"));
    vi.mocked(exportPdf).mockResolvedValueOnce(
      new NodeBlob([pdfBytes], { type: "application/pdf" }) as unknown as Blob,
    );
    fireEvent.click(build());
    await screen.findByText(/PDF ready/);
    const reviewed = vi.mocked(exportPdf).mock.calls[1][1].reviewedWords;
    expect(reviewed?.get("synthetic-page")?.[1].text).toBe("١٬٢٣٤٫٥٠");
    const share = screen.getByRole("button", { name: "Share" });
    expect(share).toBeDisabled();
    await act(async () => release({ uri: oldUri }));
    expect(nativeShare.share).not.toHaveBeenCalled();
    await waitFor(() => expect(share).toBeEnabled());
    nativeShare.write.mockResolvedValueOnce({ uri: "file:///cache/new-reviewed.pdf" });
    fireEvent.click(share);
    await waitFor(() => expect(nativeShare.share).toHaveBeenCalledTimes(1));
    expect(nativeShare.share).toHaveBeenCalledWith(
      expect.objectContaining({ url: "file:///cache/new-reviewed.pdf" }),
    );
    const data = nativeShare.write.mock.calls[1][0].data;
    expect(Uint8Array.from(atob(data), (char) => char.charCodeAt(0))).toEqual(pdfBytes);
    const firstPath = nativeShare.write.mock.calls[0][0].path;
    const secondPath = nativeShare.write.mock.calls[1][0].path;
    expect(firstPath).not.toBe(secondPath);
    expect(secondPath).toMatch(/\/Synthetic invoice\.pdf$/);
  });
});
