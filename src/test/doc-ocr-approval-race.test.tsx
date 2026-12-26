import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Route } from "@/routes/doc.$id";
import { I18nProvider } from "@/lib/i18n";
import { defaultSettings } from "@/lib/imaging";
import { getDoc, getPages, type PageRecord } from "@/lib/db";
import { recognizeAppPage } from "@/lib/app-local-ocr";
import { sha256 } from "@/lib/sha256";
import { exportPdf } from "@/lib/pdf";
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
vi.mock("@/components/PageEditor", () => ({ PageEditor: () => null }));
vi.mock("@/components/InvoiceQrReader", () => ({ InvoiceQrReader: () => null }));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  getDoc: vi.fn(),
  getPages: vi.fn(),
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
  const processed = new Blob(["synthetic pixels"], { type: "image/jpeg" });
  Object.defineProperty(processed, "arrayBuffer", {
    value: async () => new Uint8Array([1, 2, 3]).buffer,
  });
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
  vi.mocked(getPages).mockResolvedValue([page]);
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
async function openReview() {
  const menu = screen.getByRole("button", { name: "Page options 1" });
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
