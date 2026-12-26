import { createHash } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route } from "@/routes/doc.$id";
import { I18nProvider } from "@/lib/i18n";
import { defaultSettings } from "@/lib/imaging";
import { getDoc, getPages, savePageEdits, type PageRecord } from "@/lib/db";
import { recognizeAppPage } from "@/lib/app-local-ocr";
import { sha256 } from "@/lib/sha256";
import { exportPdf } from "@/lib/pdf";
import { buildPage, renderOutputs } from "@/lib/pages";
import { PAGE_A_JPEG } from "./fixtures";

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
  const replacement = new File(
    ["different original amount 999.99 outside crop"],
    "replacement.jpg",
    { type: "image/jpeg" },
  );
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
