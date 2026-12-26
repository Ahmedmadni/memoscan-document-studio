import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileSignature,
  FileText,
  GripVertical,
  Loader2,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Share2,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AppHeader } from "@/components/AppHeader";
import { InvoiceQrReader } from "@/components/InvoiceQrReader";
import { ImagePickers } from "@/components/ImagePickers";
import { PageEditor } from "@/components/PageEditor";
import { PageOcrReview } from "@/components/PageOcrReview";
import { LOCAL_OCR_REVIEW } from "@/lib/app-local-ocr";
import type { ReviewedPdfWord } from "@/lib/searchable-pdf";
import { sha256 } from "@/lib/sha256";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import {
  getDoc,
  getPages,
  putDoc,
  savePageEdits,
  appendPage,
  uid,
  type DocCategory,
  type DocRecord,
  type PageRecord,
} from "@/lib/db";
import { addFilesToDoc, applyFilterToAllPages, movePage, reorderPages } from "@/lib/docOps";
import { errorKey } from "@/lib/errors";
import { useI18n, type TKey } from "@/lib/i18n";
import type { FilterMode } from "@/lib/imaging";
import { buildPage, renderOutputs } from "@/lib/pages";
import { PendingDeletes } from "@/lib/pendingDeletes";
import { isNative } from "@/lib/native";
import {
  canShareFile,
  downloadBlob,
  exportPdf,
  formatBytes,
  safeFilename,
  setPendingSignPdf,
  shareFile,
  type PdfLayoutMode,
  type PdfPageSize,
  type PdfQuality,
} from "@/lib/pdf";
import { formatZatcaSummary, type ZatcaInvoiceData } from "@/lib/zatca";

export const Route = createFileRoute("/doc/$id")({
  head: () => ({
    meta: [
      { title: "Document — Waraqah" },
      {
        name: "description",
        content: "Edit scanned pages, arrange document order and export PDFs on your device.",
      },
      { property: "og:title", content: "Document — Waraqah" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
      {
        property: "og:description",
        content: "Private on-device page editing, ordering and PDF export.",
      },
    ],
  }),
  component: DocPage,
});

const BATCH_FILTERS: [FilterMode, TKey][] = [
  ["magic", "fMagic"],
  ["text", "fText"],
  ["paper", "fPaper"],
  ["enhance", "fEnhance"],
  ["bw", "fBw"],
  ["original", "fOriginal"],
];

type ReviewImageHashes = { processed: string; original: string };

async function hashReviewImage(image: Blob, isCurrent: () => boolean) {
  const bytes = new Uint8Array(await image.arrayBuffer());
  if (!isCurrent()) return null;
  const hash = await sha256(bytes);
  return isCurrent() ? hash : null;
}

/** Keep both images bound to manual approval. Hash sequentially so a large
 * original does not have to coexist with a second full image buffer. */
async function reviewImageHashes(
  page: PageRecord,
  isCurrent: () => boolean,
): Promise<ReviewImageHashes | null> {
  const processed = await hashReviewImage(page.processed, isCurrent);
  if (!processed || !isCurrent()) return null;
  // Some pages use the exact same immutable Blob for both roles.
  const original =
    page.original === page.processed ? processed : await hashReviewImage(page.original, isCurrent);
  return original && isCurrent() ? { processed, original } : null;
}

function DocPage() {
  const { id } = Route.useParams();
  const { t, lang } = useI18n();
  const navigate = useNavigate();
  const [doc, setDoc] = useState<DocRecord | null | undefined>(undefined);
  const [pages, setPages] = useState<PageRecord[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<PageRecord | null>(null);
  const [ocrPage, setOcrPage] = useState<PageRecord | null>(null);
  const [quality, setQuality] = useState<PdfQuality>("medium");
  const [size, setSize] = useState<PdfPageSize>("fit");
  const [layout, setLayout] = useState<PdfLayoutMode>("standard");
  const [pageNumbers, setPageNumbers] = useState(false);
  const [watermarkText, setWatermarkText] = useState("");
  const [notes, setNotes] = useState("");
  const [pdf, setPdf] = useState<Blob | null>(null);
  const [sharingPdf, setSharingPdf] = useState(false);
  const shareInFlight = useRef(false);
  // A completed export belongs to the settings and approvals that started it.
  const pdfRevision = useRef(Symbol());
  const [pdfReviews, setPdfReviews] = useState<
    Record<string, { hashes: ReviewImageHashes; words: ReviewedPdfWord[] }>
  >({});
  // getPages may return fewer records than the document references. Never
  // expose a partial, duplicate or foreign page snapshot for review/export.
  const snapshotComplete =
    doc != null &&
    doc.id === id &&
    doc.pageIds.length === pages.length &&
    new Set(doc.pageIds).size === doc.pageIds.length &&
    doc.pageIds.every((pageId, index) => pages[index]?.id === pageId && pages[index]?.docId === id);
  // Reopening or editing a page supersedes any approval still hashing it.
  const reviewRevisions = useRef(new Map<string, symbol>());
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<string | null>(null);
  const actionBusy = useRef(false);
  const exportSectionRef = useRef<HTMLElement>(null);
  // Soft deletes awaiting undo or finalization; finalized on unmount.
  const pendingDeletes = useRef<PendingDeletes | null>(null);
  pendingDeletes.current ??= new PendingDeletes(6000, (error) => toast.error(t(errorKey(error))));
  useEffect(
    () => () => {
      void pendingDeletes.current?.dispose().catch(() => {});
    },
    [],
  );
  // A small movement threshold keeps taps (open editor) from starting a drag.
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const load = useCallback(async () => {
    try {
      const d = await getDoc(id);
      const loadedPages = d ? await getPages(d) : [];
      // Publish the two reads together; the invariant below still detects
      // an inconsistent result if another session mutated storage between them.
      setDoc(d ?? null);
      setNotes(d?.notes ?? "");
      setPages(loadedPages);
    } catch (e) {
      toast.error(t(errorKey(e)));
      setDoc(null);
    }
  }, [id, t]);
  useEffect(() => {
    void load();
  }, [load]);
  useLayoutEffect(() => {
    pdfRevision.current = Symbol();
    setPdf(null);
    // Invalidate pending work before painting a changed snapshot or leaving the route.
    return () => {
      pdfRevision.current = Symbol();
    };
  }, [id, doc?.pageIds, pages, quality, size, layout, pageNumbers, watermarkText, pdfReviews]);
  useLayoutEffect(() => {
    if (!doc || snapshotComplete) return;
    reviewRevisions.current.clear();
    setPdfReviews((old) => (Object.keys(old).length ? {} : old));
    setOcrPage(null);
    setEditing(null);
  }, [doc, snapshotComplete]);
  useEffect(() => {
    const revisions = reviewRevisions.current;
    setPdfReviews({});
    return () => revisions.clear();
  }, [id]);

  function invalidatePdfReview(pageId: string) {
    reviewRevisions.current.delete(pageId);
    setPdfReviews((old) => {
      if (!old[pageId]) return old;
      const next = { ...old };
      delete next[pageId];
      return next;
    });
  }

  function invalidateAllPdfReviews() {
    reviewRevisions.current.clear();
    setPdfReviews((old) => (Object.keys(old).length ? {} : old));
  }

  function openOcrReview(page: PageRecord) {
    invalidatePdfReview(page.id);
    reviewRevisions.current.set(page.id, Symbol());
    setOcrPage(page);
  }

  async function publishStoredSnapshot(next: DocRecord) {
    try {
      const loadedPages = await getPages(next);
      setDoc(next);
      setPages(loadedPages);
    } catch (error) {
      // The write already committed. Do not keep exporting the old page list
      // if the follow-up read failed.
      setDoc(next);
      setPages([]);
      throw error;
    }
  }

  async function saveOrder(ids: string[], d = doc) {
    if (!d) return;
    const next = { ...d, pageIds: ids, updatedAt: Date.now() };
    await putDoc(next);
    await publishStoredSnapshot(next);
  }
  const run = async <T,>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
    if (actionBusy.current) return;
    actionBusy.current = true;
    setBusy(label || t("processing"));
    try {
      return await fn();
    } catch (e) {
      toast.error(t(errorKey(e)));
      return undefined;
    } finally {
      actionBusy.current = false;
      setBusy(null);
    }
  };

  // Editor callbacks must hold the same lock as other document mutations.
  // Unlike run(), propagate errors so the editor never reports a failed save
  // as successful. Withdraw old bytes before the first asynchronous write.
  async function runEditorMutation(fn: () => Promise<void>) {
    if (actionBusy.current) throw new Error("EDITOR_BUSY");
    actionBusy.current = true;
    pdfRevision.current = Symbol();
    setPdf(null);
    setBusy(t("processing"));
    try {
      await fn();
    } finally {
      actionBusy.current = false;
      setBusy(null);
    }
  }

  if (doc === undefined)
    return (
      <Shell>
        <p className="flex gap-2 text-muted-foreground">
          <Loader2 className="animate-spin" />
          {t("loading")}
        </p>
      </Shell>
    );
  if (doc === null)
    return (
      <Shell>
        <p>{t("notFound")}</p>
        <Link to="/documents" className="text-primary underline">
          {t("back")}
        </Link>
      </Shell>
    );

  if (!snapshotComplete)
    return (
      <Shell>
        <p role="alert" className="rounded-md border border-warning/50 bg-muted p-3 text-sm">
          {t("docSnapshotIncomplete")}
        </p>
        <Button disabled={!!busy} onClick={() => void run(t("loading"), load)}>
          {t("docSnapshotReload")}
        </Button>
        <Link to="/documents" className="text-primary underline">
          {t("back")}
        </Link>
      </Shell>
    );

  const ids = doc.pageIds;
  const reviewedCount = pages.filter((p) => pdfReviews[p.id]).length;
  async function buildSearchable() {
    if (layout !== "standard" || reviewedCount !== pages.length) return;
    const revision = pdfRevision.current;
    const isCurrent = () => pdfRevision.current === revision;
    await run(t("processing"), async () => {
      setPdf(null);
      const words = new Map<string, readonly ReviewedPdfWord[]>();
      for (const page of pages) {
        const review = pdfReviews[page.id];
        let actual: ReviewImageHashes | null = null;
        try {
          if (review) actual = await reviewImageHashes(page, isCurrent);
        } catch {
          // A source photo that cannot be read is not a valid approval.
          // Handle it with the same fail-closed path as a changed digest.
        }
        if (!isCurrent()) return;
        if (
          !review ||
          !actual ||
          review.hashes.processed !== actual.processed ||
          review.hashes.original !== actual.original
        ) {
          invalidatePdfReview(page.id);
          toast.error(t("ocrPdfReviewAll"));
          return;
        }
        words.set(page.id, review.words);
      }
      const result = await exportPdf(
        pages,
        { quality, pageSize: size, layout, pageNumbers, watermarkText, reviewedWords: words },
        (a, b) => setBusy(`${t("processing")} ${a}/${b}`),
      );
      if (pdfRevision.current === revision) setPdf(result);
    });
  }

  async function buildImagePdf() {
    const revision = pdfRevision.current;
    await run(t("processing"), async () => {
      setPdf(null);
      const result = await exportPdf(
        pages,
        { quality, pageSize: size, layout, pageNumbers, watermarkText },
        (a, b) => setBusy(`${t("processing")} ${a}/${b}`),
      );
      if (pdfRevision.current === revision) setPdf(result);
    });
  }
  const move = (i: number, d: number) => void run("", () => saveOrder(movePage(ids, i, d)));
  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    const next = reorderPages(ids, from, to);
    if (next !== ids) void run("", () => saveOrder(next));
  };
  const softDeletePage = (p: PageRecord) => {
    const manager = pendingDeletes.current;
    if (!manager) return;
    void run("", async () => {
      const next = await manager.remove(doc.id, p.id);
      if (!next) return;
      await publishStoredSnapshot(next);
      const finalize = () => void manager.finalize(p.id).catch((e) => toast.error(t(errorKey(e))));
      toast(t("pageDeleted"), {
        duration: 6000,
        action: {
          label: t("undo"),
          onClick: () => {
            void run("", async () => {
              const restored = await manager.restore(p.id);
              if (restored) await publishStoredSnapshot(restored);
            });
          },
        },
        onAutoClose: finalize,
        onDismiss: finalize,
      });
    });
  };

  async function saveInvoiceNotes(invoice: ZatcaInvoiceData) {
    if (!doc) return;
    const block = formatZatcaSummary(invoice, lang);
    if (notes.includes(block)) return;
    const nextNotes = notes ? `${notes}\n\n${block}` : block;
    const next = {
      ...doc,
      notes: nextNotes,
      category: doc.category ?? "invoices",
      updatedAt: Date.now(),
    } satisfies DocRecord;
    await putDoc(next);
    setDoc(next);
    setNotes(nextNotes);
  }

  async function triggerSignHandoff() {
    if (!doc) return;
    const revision = pdfRevision.current;
    await run(t("processing"), async () => {
      const built =
        pdf ??
        (await exportPdf(
          pages,
          { quality, pageSize: size, layout, pageNumbers, watermarkText },
          (a, b) => setBusy(`${t("processing")} ${a}/${b}`),
        ));
      if (pdfRevision.current !== revision) return;
      const buf = await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(built);
      });
      if (pdfRevision.current !== revision) return;
      setPendingSignPdf(safeFilename(doc.name), new Uint8Array(buf));
      await navigate({ to: "/sign" });
    });
  }

  return (
    <div className="min-h-screen pb-24">
      <AppHeader
        start={
          <Link
            to="/documents"
            aria-label={t("back")}
            className="grid size-9 place-items-center rounded-md hover:bg-muted"
          >
            <ArrowLeft className="size-5 rtl:rotate-180" />
          </Link>
        }
      />
      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 pb-20">
        {/* CamScanner Document Header Card */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-5">
          <div className="min-w-0 flex-1">
            <input
              aria-label={t("docName")}
              defaultValue={doc.name}
              onBlur={(e) => {
                const name = e.target.value.trim();
                if (name && name !== doc.name) void run("", () => saveOrder(ids, { ...doc, name }));
              }}
              className="w-full rounded-lg border-0 bg-transparent font-display text-xl font-bold outline-none focus:ring-2 focus:ring-ring md:text-2xl"
            />
            <p className="mt-0.5 text-xs text-muted-foreground">
              {pages.length} {t("pages")} ·{" "}
              {new Date(doc.updatedAt).toLocaleDateString(lang === "ar" ? "ar-EG" : "en-GB")}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              aria-label={t("docCategory")}
              value={doc.category ?? ""}
              onChange={(e) => {
                const val = (e.target.value || undefined) as DocCategory | undefined;
                void run("", () => saveOrder(ids, { ...doc, category: val }));
              }}
              className="h-9 rounded-lg border bg-background px-3 text-xs font-medium"
            >
              <option value="">{t("docCategory")}: —</option>
              <option value="contracts">{t("catContracts")}</option>
              <option value="invoices">{t("catInvoices")}</option>
              <option value="ids">{t("catIds")}</option>
              <option value="signed">{t("catSigned")}</option>
            </select>
            {pages.length > 0 && (
              <Button
                size="sm"
                onClick={() =>
                  exportSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
                }
                aria-label={t("exportTitle")}
                className="gap-1.5 rounded-lg font-bold"
              >
                <FileText className="size-4" />
                PDF
              </Button>
            )}
          </div>
        </div>

        <ImagePickers
          key={doc.id}
          draftKey={`doc:${doc.id}`}
          size="default"
          disabled={!!busy}
          onFiles={async (files, edits, sourceDraft) =>
            (await run(t("processing"), async () => {
              const r = await addFilesToDoc(
                doc.id,
                files,
                (a, b) => setBusy(`${t("processing")} ${a}/${b}`),
                edits,
                sourceDraft,
              );
              if (r.failed) toast.error(t(errorKey(r.firstError)));
              await load();
              return r.failedFiles;
            })) ?? files
          }
        />
        {busy && (
          <p role="status" className="flex items-center gap-2 text-sm text-primary">
            <Loader2 className="size-4 animate-spin" />
            {busy}
          </p>
        )}

        {pages.length === 0 ? (
          <p className="rounded-2xl border border-dashed p-10 text-center text-muted-foreground">
            {t("noPages")}
          </p>
        ) : (
          <>
            <section
              className="space-y-2 rounded-lg border bg-card p-3"
              aria-label={t("batchFilterLabel")}
            >
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-primary">
                <Sparkles className="size-4" />
                {t("batchFilterLabel")}
              </h2>
              <div className="flex gap-2 overflow-x-auto p-0.5">
                {BATCH_FILTERS.map(([f, labelKey]) => (
                  <Button
                    variant="outline"
                    key={f}
                    disabled={!!busy}
                    onClick={() =>
                      void run(t("processing"), async () => {
                        await applyFilterToAllPages(doc.id, f, (a, b) =>
                          setBusy(`${t("processing")} ${a}/${b}`),
                        );
                        invalidateAllPdfReviews();
                        await load();
                        toast.success(t("appliedToAll"));
                      })
                    }
                    className="shrink-0 text-xs"
                  >
                    {t(labelKey)}
                  </Button>
                ))}
              </div>
            </section>
            <p className="text-xs text-muted-foreground">{t("reorderHint")}</p>
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
              <SortableContext items={ids} strategy={rectSortingStrategy}>
                <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {pages.map((p, i) => (
                    <SortablePageCard
                      key={p.id}
                      disabled={!!busy}
                      page={p}
                      index={i}
                      total={pages.length}
                      onEdit={() => setEditing(p)}
                      onRecognize={LOCAL_OCR_REVIEW ? () => openOcrReview(p) : undefined}
                      onMove={(d) => move(i, d)}
                      onDuplicate={() =>
                        run("", async () => {
                          const copy = {
                            ...p,
                            id: uid(),
                            createdAt: Date.now(),
                            captureKey: undefined,
                          };
                          await appendPage(copy, p.id);
                          await load();
                        })
                      }
                      onReplace={() => {
                        replaceTarget.current = p.id;
                        replaceInput.current?.click();
                      }}
                      onDelete={() => softDeletePage(p)}
                    />
                  ))}
                </ul>
              </SortableContext>
            </DndContext>
          </>
        )}
        <input
          ref={replaceInput}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            const pid = replaceTarget.current;
            if (f && pid)
              void run(t("processing"), async () => {
                await savePageEdits(doc.id, [await buildPage(doc.id, f, pid)]);
                // Approval concerns the original as well as the processed image.
                // A replacement may have identical processed bytes after cropping.
                invalidatePdfReview(pid);
                await load();
              });
          }}
        />

        {pages.length > 0 && (
          <section className="space-y-3 border-t pt-5">
            <details className="rounded-lg border bg-card p-3">
              <summary className="cursor-pointer text-sm font-semibold">
                {t("ocrNotesTitle")}
              </summary>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const summary = pages
                        .map(
                          (p, idx) =>
                            `[${t("page")} ${idx + 1}: ${p.width}×${p.height}px · ${p.settings.filter}]`,
                        )
                        .join("\n");
                      const nextNotes = notes ? `${notes}\n${summary}` : summary;
                      setNotes(nextNotes);
                      void run("", () => saveOrder(ids, { ...doc, notes: nextNotes }));
                    }}
                  >
                    {t("autoAnalyzePage")}
                  </Button>
                  {notes && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        void navigator.clipboard?.writeText(notes);
                        toast.success(t("copiedText"));
                      }}
                    >
                      <Copy className="me-1 size-3.5" />
                      {t("copyText")}
                    </Button>
                  )}
                </div>
              </div>
              <textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                onBlur={() => {
                  if (notes !== (doc.notes ?? "")) {
                    void run("", () => saveOrder(ids, { ...doc, notes }));
                  }
                }}
                placeholder={t("ocrNotesPlaceholder")}
                rows={3}
                className="w-full rounded-xl border bg-background p-3 text-sm outline-none focus:ring-2 focus:ring-ring"
              />
            </details>
            <details className="rounded-lg border bg-card p-3">
              <summary className="cursor-pointer text-sm font-semibold">{t("zatcaTitle")}</summary>
              <div className="pt-3">
                <InvoiceQrReader onSave={saveInvoiceNotes} />
              </div>
            </details>
          </section>
        )}

        {pages.length > 0 && (
          <section ref={exportSectionRef} className="scroll-mt-20 space-y-3 border-t pt-5">
            <h2 className="text-lg font-semibold">{t("exportTitle")}</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <ExportSelect
                label={t("quality")}
                value={quality}
                onChange={setQuality}
                options={[
                  ["high", t("qHigh")],
                  ["medium", t("qMedium")],
                  ["small", t("qSmall")],
                ]}
              />
              <ExportSelect
                label={t("pageSize")}
                value={layout === "id-card" ? "a4" : size}
                onChange={setSize}
                disabled={layout === "id-card"}
                options={[
                  ["fit", t("sizeFit")],
                  ["a4", t("sizeA4")],
                ]}
              />
              <ExportSelect
                label={t("layoutMode")}
                value={layout}
                onChange={setLayout}
                className="col-span-2 sm:col-span-1"
                options={[
                  ["standard", t("layoutStandard")],
                  ["id-card", t("layoutIdCard")],
                ]}
              />
            </div>
            <details className="rounded-lg border bg-background px-3 py-2">
              <summary className="cursor-pointer text-sm font-medium">
                {t("exportMoreOptions")}
              </summary>
              <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
                <label className="inline-flex min-h-9 items-center gap-2">
                  <Switch
                    aria-label={t("pageNumbers")}
                    checked={pageNumbers}
                    onCheckedChange={setPageNumbers}
                  />
                  <span>{t("pageNumbers")}</span>
                </label>
                {layout === "standard" && (
                  <input
                    value={watermarkText}
                    onChange={(e) => setWatermarkText(e.target.value)}
                    aria-label={t("watermarkLabel")}
                    placeholder={t("watermarkLabel")}
                    className="h-9 min-w-36 flex-1 rounded-md border bg-card px-3 text-sm"
                  />
                )}
              </div>
            </details>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
              <Button
                className="h-auto min-h-10 whitespace-normal px-2 sm:px-4"
                disabled={!!busy}
                onClick={() => void buildImagePdf()}
              >
                {t("buildPdf")}
              </Button>
              <Button
                variant="secondary"
                className="h-auto min-h-10 whitespace-normal px-2 sm:px-4"
                disabled={!!busy}
                onClick={() => void triggerSignHandoff()}
              >
                <FileSignature />
                {t("signThisPdf")}
              </Button>
            </div>
            {LOCAL_OCR_REVIEW && layout === "standard" && (
              <div className="space-y-2 rounded-lg border p-3 text-sm">
                <p>
                  {t("ocrPdfStatus")}: {reviewedCount}/{pages.length}
                </p>
                <p className="text-muted-foreground">{t("ocrPdfReviewAll")}</p>
                <Button
                  variant="outline"
                  className="min-h-11 w-full whitespace-normal"
                  disabled={!!busy || reviewedCount !== pages.length}
                  onClick={() => void buildSearchable()}
                >
                  {t("ocrPdfBuild")}
                </Button>
              </div>
            )}
            {pdf && (
              <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                <span className="me-auto text-sm font-medium text-success">
                  {t("pdfReady")} · {formatBytes(pdf.size)}
                </span>
                {!isNative() && (
                  <Button
                    variant="outline"
                    disabled={!!busy}
                    onClick={() => {
                      if (!actionBusy.current) downloadBlob(pdf, safeFilename(doc.name));
                    }}
                  >
                    <Download />
                    {t("download")}
                  </Button>
                )}
                <Button
                  variant="outline"
                  disabled={!!busy || sharingPdf}
                  onClick={async () => {
                    if (actionBusy.current || shareInFlight.current) return;
                    const fn = safeFilename(doc.name);
                    if (!canShareFile(pdf, fn)) {
                      toast.info(t("shareUnavailable"));
                      return;
                    }
                    const revision = pdfRevision.current;
                    const isCurrent = () =>
                      pdfRevision.current === revision && !actionBusy.current;
                    shareInFlight.current = true;
                    setSharingPdf(true);
                    try {
                      if ((await shareFile(pdf, fn, isCurrent)) === "shared" && isCurrent())
                        toast.success(t("shared"));
                    } catch {
                      if (isCurrent()) toast.error(t("shareUnavailable"));
                    } finally {
                      shareInFlight.current = false;
                      setSharingPdf(false);
                    }
                  }}
                >
                  <Share2 />
                  {t("share")}
                </Button>
              </div>
            )}
          </section>
        )}
      </main>
      {LOCAL_OCR_REVIEW && ocrPage?.docId === doc.id && (
        <PageOcrReview
          key={ocrPage.id}
          image={ocrPage.processed}
          originalImage={ocrPage.original}
          onClose={() => setOcrPage(null)}
          onReviewedPdfPage={(words) => {
            const page = ocrPage;
            const revision = reviewRevisions.current.get(page.id);
            if (!revision) return;
            const isCurrent = () => reviewRevisions.current.get(page.id) === revision;
            void (async () => {
              const hashes = await reviewImageHashes(page, isCurrent);
              if (!hashes || !isCurrent()) return;
              setPdfReviews((old) =>
                isCurrent() ? { ...old, [page.id]: { hashes, words } } : old,
              );
            })().catch(() => {
              if (isCurrent()) toast.error(t("ocrPdfReviewAll"));
            });
          }}
        />
      )}
      {editing && (
        <PageEditor
          key={editing.id}
          page={editing}
          onClose={() => setEditing(null)}
          onApplyAll={(filter) =>
            runEditorMutation(async () => {
              await applyFilterToAllPages(doc.id, filter);
              invalidateAllPdfReviews();
              await load();
            })
          }
          onSave={(settings) =>
            runEditorMutation(async () => {
              const out = await renderOutputs(editing.original, settings);
              await savePageEdits(doc.id, [{ ...editing, ...out, settings }]);
              invalidatePdfReview(editing.id);
              await load();
            })
          }
        />
      )}
    </div>
  );
}

function SortablePageCard({
  page: p,
  index: i,
  total,
  onEdit,
  onRecognize,
  onMove,
  onDuplicate,
  onReplace,
  onDelete,
  disabled = false,
}: {
  page: PageRecord;
  index: number;
  total: number;
  onEdit: () => void;
  onRecognize?: (() => void) | undefined;
  onMove: (delta: number) => void;
  onDuplicate: () => void;
  onReplace: () => void;
  onDelete: () => void;
  disabled?: boolean;
}) {
  const { t, lang } = useI18n();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: p.id,
    disabled,
  });
  const numStr = String(i + 1).padStart(2, "0");
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`overflow-hidden rounded-lg border bg-card shadow-paper ${
        isDragging ? "z-10 opacity-60 ring-2 ring-primary" : ""
      }`}
    >
      <div className="relative">
        <Button
          variant="ghost"
          className="relative flex h-72 w-full items-center justify-center rounded-none bg-muted p-4 hover:bg-muted"
          onClick={onEdit}
          disabled={disabled}
          aria-label={`${t("edit")} ${i + 1}`}
        >
          <img src={p.thumb} alt="" className="max-h-full max-w-full rounded object-contain" />
          <span className="absolute start-2 top-2 rounded-md bg-primary px-2 py-0.5 font-mono text-xs font-bold text-primary-foreground shadow">
            {numStr}
          </span>
        </Button>
        <Button
          variant="ghost"
          size="icon"
          {...attributes}
          {...listeners}
          disabled={disabled}
          aria-label={`${t("dragToReorder")} ${i + 1}`}
          title={t("dragToReorder")}
          className="camera-tool absolute end-2 top-2 grid size-11 cursor-grab touch-none place-items-center rounded-md bg-stage/80 active:cursor-grabbing"
        >
          <GripVertical className="size-4" />
        </Button>
      </div>
      <p
        className={`px-2.5 pt-1.5 text-[11px] font-medium ${
          p.autoDetected ? "text-success" : "text-warning"
        }`}
      >
        {p.autoDetected ? t("autoBadge") : t("manualBadge")}
      </p>
      <div className="flex items-center justify-between gap-2 p-2.5">
        <Button variant="secondary" disabled={disabled} className="min-h-11" onClick={onEdit}>
          <Pencil />
          {t("edit")}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="icon"
              className="size-11"
              aria-label={`${t("pageActions")} ${i + 1}`}
              disabled={disabled}
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {onRecognize && (
              <DropdownMenuItem onSelect={onRecognize}>
                {lang === "ar" ? "استخراج النص للمراجعة" : "Extract text for review"}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem disabled={i === 0} onSelect={() => onMove(-1)}>
              <ChevronUp /> {t("moveEarlier")}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={i === total - 1} onSelect={() => onMove(1)}>
              <ChevronDown /> {t("moveLater")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onDuplicate}>
              <Copy /> {t("duplicate")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onReplace}>
              <RefreshCw /> {t("replace")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive" onSelect={onDelete}>
              <Trash2 /> {t("delete")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen">
      <AppHeader />
      <main className="mx-auto max-w-5xl space-y-3 px-4 py-10">{children}</main>
    </div>
  );
}

function ExportSelect<T extends string>({
  label,
  value,
  onChange,
  options,
  disabled,
  className = "",
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: [T, string][];
  disabled?: boolean;
  className?: string;
}) {
  return (
    <label className={`grid min-w-0 gap-1 text-sm ${className}`}>
      <span className="text-muted-foreground">{label}</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as T)}
        className="h-10 min-w-0 w-full rounded-lg border bg-background px-2 font-medium focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
      >
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}
