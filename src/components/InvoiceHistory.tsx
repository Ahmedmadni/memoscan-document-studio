import { useEffect, useState } from "react";
import { InvoiceQrReader } from "@/components/InvoiceQrReader";
import {
  listInvoices,
  saveInvoice,
  deleteInvoice,
  restoreInvoices,
  type InvoiceRecord,
} from "@/lib/db";
import {
  filterInvoices,
  invoiceTotals,
  invoiceCsv,
  possibleDuplicate,
} from "@/lib/invoice-history";
import { decodeInvoiceBackup, encodeInvoiceBackup } from "@/lib/invoice-backup";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { isNative } from "@/lib/native";
import { downloadBlob, shareFile } from "@/lib/pdf";
import { invoiceXlsx, XLSX_MIME } from "@/lib/invoice-xlsx";

export function InvoiceHistory() {
  const { t, dir } = useI18n();
  const [records, setRecords] = useState<InvoiceRecord[]>([]);
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [managing, setManaging] = useState(false);
  useEffect(() => {
    let active = true;
    void listInvoices()
      .then((items) => {
        if (active) setRecords(items);
      })
      .catch(() => {
        if (active) setFailed(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  const visible = filterInvoices(records, query, from, to);
  const totals = invoiceTotals(visible);
  const exportVisible = async (format: "csv" | "xlsx") => {
    setManaging(true);
    try {
      const headers = [
        t("invoiceSeller"),
        t("invoiceVatNumber"),
        t("invoiceTimestamp"),
        t("invoiceNet"),
        t("invoiceVatAmount"),
        t("invoiceTotal"),
      ];
      const file =
        format === "xlsx"
          ? new Blob([invoiceXlsx(visible, headers, dir === "rtl")], { type: XLSX_MIME })
          : new Blob([invoiceCsv(visible, headers)], { type: "text/csv;charset=utf-8" });
      const filename = "invoices." + format;
      if (isNative()) {
        await shareFile(file, filename);
      } else {
        downloadBlob(file, filename);
      }
    } catch {
      toast.error(t("errGeneric"));
    } finally {
      setManaging(false);
    }
  };
  return (
    <>
      <InvoiceQrReader
        saveLabel="invoiceSaveHistory"
        onSave={async (invoice) => {
          const existing = await listInvoices();
          if (possibleDuplicate(existing, invoice) && !window.confirm(t("invoiceDuplicate"))) {
            throw new Error("DUPLICATE_CANCELLED");
          }
          const record = await saveInvoice(invoice);
          setRecords([record, ...existing]);
          setFailed(false);
        }}
      />
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h2 className="font-semibold">{t("invoiceHistory")}</h2>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t("invoiceSearch")}
          placeholder={t("invoiceSearch")}
          className="w-full rounded-md border bg-background px-3 py-2 text-sm"
        />
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="grid gap-1 text-sm">
            {t("invoiceFrom")}
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm">
            {t("invoiceTo")}
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={loading || managing || failed || !visible.length}
            onClick={() => void exportVisible("xlsx")}
          >
            {t("invoiceExportXlsx")}
          </Button>
          <Button
            variant="outline"
            disabled={loading || managing || failed || !visible.length}
            onClick={() => void exportVisible("csv")}
          >
            {t("invoiceExportCsv")}
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={loading || managing || failed}
            onClick={async () => {
              setManaging(true);
              try {
                const backup = encodeInvoiceBackup(await listInvoices());
                const url = URL.createObjectURL(new Blob([backup], { type: "application/json" }));
                const link = document.createElement("a");
                link.href = url;
                link.download = "waraqah-invoices.json";
                link.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              } catch {
                toast.error(t("errGeneric"));
              } finally {
                setManaging(false);
              }
            }}
          >
            {t("invoiceBackup")}
          </Button>
          <label className="grid gap-1 text-sm">
            {t("invoiceRestore")}
            <input
              type="file"
              accept=".json,application/json"
              disabled={loading || managing}
              onChange={async (event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (!file) return;
                setManaging(true);
                try {
                  if (file.size > 10_000_000) throw new Error("BACKUP_TOO_LARGE");
                  const restored = decodeInvoiceBackup(await file.text());
                  if (!window.confirm(t("invoiceRestoreConfirm"))) return;
                  await restoreInvoices(restored);
                  setRecords(await listInvoices());
                  setFailed(false);
                  toast.success(t("saved"));
                } catch {
                  toast.error(t("errGeneric"));
                } finally {
                  setManaging(false);
                }
              }}
            />
          </label>
        </div>
        {failed && <p role="alert">{t("errGeneric")}</p>}
        {!loading && !failed && (
          <div className="grid gap-2 rounded-lg border p-3 text-sm">
            <p>
              {t("invoiceHistory")}: {totals.count}
            </p>
            <p>
              {t("invoiceNet")}: <bdi>{totals.net} SAR</bdi>
            </p>
            <p>
              {t("invoiceVatAmount")}: <bdi>{totals.vat} SAR</bdi>
            </p>
            <p>
              {t("invoiceTotal")}: <bdi>{totals.total} SAR</bdi>
            </p>
          </div>
        )}
        {!loading && !failed && !visible.length && <p>{t("invoiceHistoryEmpty")}</p>}
        {visible.map((item) => (
          <article key={item.id} className="space-y-1 rounded-lg border p-3 text-sm">
            <h3 className="break-words font-medium">{item.sellerName}</h3>
            <Button
              variant="outline"
              disabled={managing}
              onClick={async () => {
                if (!window.confirm(t("invoiceDeleteConfirm"))) return;
                setManaging(true);
                try {
                  await deleteInvoice(item.id);
                  setRecords((previous) => previous.filter((record) => record.id !== item.id));
                } catch {
                  toast.error(t("errGeneric"));
                } finally {
                  setManaging(false);
                }
              }}
            >
              {t("delete")}
            </Button>
            <p dir="ltr">{item.vatNumber}</p>
            <p dir="ltr">{item.timestamp}</p>
            <p>
              {t("invoiceTotal")}: <bdi>{item.totalWithVat} SAR</bdi>
            </p>
            <p>
              {t("invoiceVatAmount")}: <bdi>{item.vatAmount} SAR</bdi>
            </p>
          </article>
        ))}
      </section>
    </>
  );
}
