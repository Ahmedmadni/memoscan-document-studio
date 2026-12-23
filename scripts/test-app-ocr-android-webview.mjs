import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const debugPort = process.env.WARAQAH_OCR_CDP_PORT ?? "9222";
const appOrigin = process.env.WARAQAH_OCR_APP_ORIGIN ?? "https://localhost";
const targets = await (await fetch("http://127.0.0.1:" + debugPort + "/json")).json();
const target = targets.find(
  (item) => item.type === "page" && new URL(item.url).origin === appOrigin,
);
assert.ok(target, "App WebView not running");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", reject, { once: true });
});
let id = 0;
function cdp(method, params) {
  return new Promise((resolve, reject) => {
    const next = ++id;
    const listener = (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== next) return;
      ws.removeEventListener("message", listener);
      if (message.error || message.result?.exceptionDetails)
        reject(new Error(JSON.stringify(message.error ?? message.result.exceptionDetails)));
      else resolve(message.result);
    };
    ws.addEventListener("message", listener);
    ws.send(JSON.stringify({ id: next, method, params }));
  });
}

// A native WebView serves a single HTML document. Wait until the real
// Capacitor router has hydrated the hash link; do not follow its SSR fallback
// /scan link or ask CDP to load a separate document.
async function waitForValue(expression, label) {
  const deadline = Date.now() + 45000;
  do {
    try {
      const evaluated = await cdp("Runtime.evaluate", {
        expression,
        returnByValue: true,
      });
      if (evaluated.result.value) return evaluated.result.value;
    } catch (error) {
      // Only the read-only startup probe may tolerate context replacement.
      // A context lost during import or OCR remains a hard test failure.
      if (
        !/Execution context was destroyed|Cannot find context with specified id/.test(String(error))
      ) {
        throw error;
      }
    }
    await new Promise((done) => setTimeout(done, 100));
  } while (Date.now() < deadline);
  throw new Error("Timed out before app OCR: " + label);
}

function findNativeScanLink() {
  if (
    document.readyState !== "complete" ||
    window.Capacitor?.getPlatform() !== "android" ||
    !window.Capacitor.isNativePlatform()
  ) {
    return undefined;
  }
  return [...document.querySelectorAll("a[href]")].find((anchor) => {
    const link = new URL(anchor.href);
    return (
      link.origin === location.origin &&
      link.pathname === location.pathname &&
      link.search === location.search &&
      link.hash === "#/scan" &&
      anchor.getClientRects().length > 0 &&
      getComputedStyle(anchor).visibility !== "hidden"
    );
  });
}

async function enterScanner() {
  const locate = "(" + findNativeScanLink.toString() + ")()";
  const href = await waitForValue(locate + "?.href ?? null", "hydrated native Scan link (#/scan)");
  const scan = new URL(href);
  assert.equal(scan.origin, appOrigin);
  assert.equal(scan.hash, "#/scan");
  const before = await cdp("Page.getFrameTree", {});
  const clicked = await cdp("Runtime.evaluate", {
    expression: `(() => {
      const link = ${locate};
      if (!link || link.href !== ${JSON.stringify(href)}) return false;
      link.click();
      return true;
    })()`,
    returnByValue: true,
    userGesture: true,
  });
  assert.equal(clicked.result.value, true, "Hydrated native Scan link disappeared before click");
  await waitForValue(
    `location.hash === "#/scan" && document.readyState === "complete" && Boolean(document.querySelector('input[type="file"][multiple]'))`,
    "hydrated native Scan route (#/scan)",
  );
  const after = await cdp("Page.getFrameTree", {});
  assert.equal(
    after.frameTree.frame.loaderId,
    before.frameTree.frame.loaderId,
    "Scan link reloaded the app",
  );
}

async function testReview(fixtures) {
  const until = async (predicate, detail) => {
    const deadline = Date.now() + 45000;
    do {
      const result = predicate();
      if (result) return result;
      await new Promise((done) => setTimeout(done, 60));
    } while (Date.now() < deadline);
    throw new Error("Timed out: " + detail);
  };
  const one = (query, scope = document) => scope.querySelector(query);
  const button = (labels, scope) =>
    [...(scope ?? document).querySelectorAll("button")].find(
      (el) =>
        labels.includes(el.textContent.trim()) || labels.includes(el.getAttribute("aria-label")),
    );
  const textRole = (role, labels) =>
    [...document.querySelectorAll('[role="' + role + '"]')].find((item) =>
      labels.includes(item.textContent.trim()),
    );
  const snapshot = () =>
    new Promise((resolve, reject) => {
      const request = indexedDB.open("memoscan");
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(["docs", "pages", "invoices"], "readonly");
        const docs = tx.objectStore("docs").getAll();
        const pages = tx.objectStore("pages").getAllKeys();
        const invoices = tx.objectStore("invoices").getAll();
        tx.oncomplete = () => {
          const data = JSON.stringify([docs.result, pages.result, invoices.result]);
          db.close();
          resolve(data);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      };
    });

  if (location.hash !== "#/scan") throw new Error("Native Scan route changed after bootstrap");
  await until(() => button(["Import images", "استيراد صور"]), "scanner import action");
  const input = await until(() => one('input[type="file"][multiple]'), "scanner images input");
  const transfer = new DataTransfer();
  for (const fixture of fixtures) {
    const image = document.createElement("canvas");
    image.width =
      fixture.variant === "baseline" ? 1600 : fixture.variant.startsWith("indic") ? 2200 : 1800;
    image.height =
      fixture.variant === "baseline" || fixture.variant === "arabic" || fixture.sidecar
        ? 1200
        : fixture.variant.startsWith("indic")
          ? 600
          : 1400;
    const pen = image.getContext("2d");
    pen.fillStyle = "white";
    pen.fillRect(0, 0, image.width, image.height);
    pen.fillStyle = "black";
    if (fixture.variant === "baseline") {
      pen.font = "bold 132px sans-serif";
      pen.fillText("Invoice AB-2049", 150, 440);
      pen.fillText("Total 15.50", 150, 740);
    } else {
      const rows = fixture.sidecar
        ? fixture.reviewed.split("\n")
        : fixture.variant === "arabic"
          ? ["فاتورة ضريبية", "رقم الفاتورة"]
          : fixture.variant.startsWith("indic")
            ? [
                fixture.variant === "indic-thousands"
                  ? "إجمالي AG-583 مبلغ ١٬٢٣٤٫٥٠ ريال"
                  : "إجمالي الفاتورة INV-722 مبلغ ٢٤٫٧٥ ريال",
              ]
            : ["Invoice AB-2049", "فاتورة ضريبية", "Total 15.50"];
      pen.textAlign = "center";
      pen.textBaseline = "middle";
      rows.forEach((row, index) => {
        const rtl = /[\u0600-\u06ff]/.test(row);
        pen.direction = rtl ? "rtl" : "ltr";
        pen.font = fixture.sidecar
          ? '95px "Noto Naskh Arabic", sans-serif'
          : rtl
            ? '145px "Noto Naskh Arabic", sans-serif'
            : "bold 132px sans-serif";
        pen.fillText(row, image.width / 2, (image.height * (index + 1)) / (rows.length + 1));
      });
    }
    const pixels = await new Promise((resolve) => image.toBlob(resolve));
    transfer.items.add(
      new File([pixels], "synthetic-ocr-" + fixture.variant + ".png", { type: "image/png" }),
    );
  }
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => /^#\/doc\/[^/?#]+/.test(location.hash), "saved native document route");
  const pageActions = (index) => button(["Page options " + index, "خيارات الصفحة " + index]);
  await until(() => pageActions(fixtures.length), "all synthetic pages saved and rendered");
  const before = await snapshot();
  const results = [];
  for (const [index, fixture] of fixtures.entries()) {
    const actions = await until(() => pageActions(index + 1), "page actions " + (index + 1));
    actions.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        button: 0,
        isPrimary: true,
        pointerType: "mouse",
      }),
    );
    const menu = await until(
      () => textRole("menuitem", ["Extract text for review", "استخراج النص للمراجعة"]),
      "app review option",
    );
    menu.click();
    const dialog = await until(() => one('[role="dialog"]'), "app OCR dialog");
    const warning = dialog.textContent.includes("٢٤٫٧٥");
    const hasOption = (value) =>
      [...dialog.querySelectorAll("select")].find((select) =>
        [...select.options].some((option) => option.value === value),
      );
    const choose = (select, value) => {
      if (!select) throw new Error("Expected a visible control for: " + value);
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    };
    choose(hasOption("ara+eng"), fixture.language);
    const extract = await until(
      () => button(["Extract text on device", "استخراج النص على الجهاز"], dialog),
      "extract action",
    );
    const read = async () => {
      extract.click();
      const field = await until(() => {
        const textarea = one("textarea", dialog);
        const error = one('[role="alert"]', dialog);
        if (error && !textarea) throw new Error("Recognition reported: " + error.textContent);
        return textarea;
      }, "recognized app text");
      return field.value;
    };
    const copy = () => button(["Copy reviewed text", "نسخ النص الذي راجعته"], dialog);
    const text = await read();
    const lockedBeforeReview = Boolean(copy()?.disabled);
    if (fixture.pdfGate) {
      const approve = () =>
        button(
          ["Approve this page for searchable PDF", "اعتماد هذه الصفحة لملف PDF قابل للبحث"],
          dialog,
        );
      if (approve() && !approve().disabled)
        throw new Error("Unreviewed OCR PDF may not be approved");
    }
    const pickAmount = (value) => one('input[type="radio"][value="' + value + '"]', dialog);
    let amountGate = null;
    if (fixture.safety) {
      const review = one('input[type="checkbox"]', dialog);
      review.click();
      const blockedAfterGeneralReview = Boolean(copy()?.disabled);
      pickAmount("uncertain").click();
      await until(
        () =>
          /Copying is blocked|النسخ متوقف/.test(one('[role="status"]', dialog)?.textContent ?? ""),
        "uncertain amount disclosed as blocked",
      );
      amountGate = blockedAfterGeneralReview && Boolean(copy()?.disabled);
      if (fixture.pdfGate) {
        const approve = button(
          ["Approve this page for searchable PDF", "اعتماد هذه الصفحة لملف PDF قابل للبحث"],
          dialog,
        );
        if (approve && !approve.disabled)
          throw new Error("Uncertain amount must block PDF layer approval");
      }
      if (fixture.variant === "baseline") {
        if (!text.includes("15.50")) throw new Error("Synthetic exact amount was not verified");
        pickAmount("verified").click();
        await until(() => copy() && !copy().disabled, "explicit amount verification");
        pickAmount("uncertain").click();
        amountGate = amountGate && Boolean(copy()?.disabled);
      }
    }
    let original = null;
    let compared = false;
    if (fixture.compare) {
      if (fixture.safety) {
        if (!copy()?.disabled || !pickAmount("uncertain")?.checked) {
          throw new Error("The uncertain amount must remain locked before switching sources");
        }
      } else {
        const review = one('input[type="checkbox"]', dialog);
        review.click();
        await until(() => copy() && !copy().disabled, "manual copy approval");
      }
      const source = hasOption("original");
      choose(source, "original");
      await until(() => !one("textarea", dialog), "no automatic original OCR or result reuse");
      original = await read();
      const lockedOriginal =
        Boolean(copy()?.disabled) && (!fixture.safety || !pickAmount("uncertain")?.checked);
      const otherReading = one("details", dialog)?.textContent.includes(text.trim());
      const meaningful = (value) =>
        value
          .replace(/\p{Cf}/gu, "")
          .replace(/\s+/g, " ")
          .trim();
      const expectedDifference = meaningful(text) !== meaningful(original);
      const discrepancy = Boolean(one('[role="alert"]', dialog));
      choose(source, "corrected");
      await until(
        () => one("textarea", dialog)?.value === text,
        "corrected result preserved after switching",
      );
      compared =
        lockedOriginal &&
        Boolean(copy()?.disabled) &&
        Boolean(otherReading) &&
        discrepancy === expectedDifference;
    }
    let sidecarReady = false;
    if (fixture.sidecar) {
      // A synthetic invoice was manually corrected by the reviewer, never an OCR accuracy claim.
      const exportButton = () =>
        button(["Export reviewed text (.txt)", "تصدير النص المُراجع (.txt)"], dialog);
      if (!exportButton()?.disabled) throw new Error("Uncertain amount did not lock export");
      const field = one("textarea", dialog);
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(field, fixture.reviewed);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await until(
        () => field.value === fixture.reviewed && exportButton()?.disabled,
        "manual corrected text still locked",
      );
      const review = one('input[type="checkbox"]', dialog);
      if (review.checked) throw new Error("Review stayed checked after editing");
      review.click();
      if (!exportButton()?.disabled) throw new Error("Amount decision still required");
      pickAmount("verified").click();
      await until(() => !exportButton()?.disabled, "explicitly verified export");
      sidecarReady = true;
    }
    let searchableReady = false;
    if (fixture.searchable) {
      const review = one('input[type="checkbox"]', dialog);
      if (!review.checked) review.click();
      pickAmount("verified").click();
      const approve = await until(
        () =>
          button(
            ["Approve this page for searchable PDF", "اعتماد هذه الصفحة لملف PDF قابل للبحث"],
            dialog,
          ),
        "verified word geometry",
      );
      if (!approve.disabled) throw new Error("Position review must independently gate PDF");
      const checks = [...dialog.querySelectorAll('input[type="checkbox"]')];
      if (checks.length !== 2) throw new Error("Expected separate position check");
      checks[1].click();
      if (approve.disabled) throw new Error("Reviewed geometry not approved");
      approve.click();
      await until(() => !one('[role="dialog"]'), "approved page closed review");
      const pdfBuild = await until(() => {
        const b = button(["Build searchable PDF (experimental)", "إنشاء PDF قابل للبحث (تجريبي)"]);
        return b && !b.disabled && b;
      }, "all reviewed pages ready");
      pdfBuild.click();
      await until(() => button(["Share", "مشاركة"]), "searchable PDF built through document UI");
      searchableReady = true;
    }
    const storesUnchanged = (await snapshot()) === before;
    const path = location.hash;
    if (fixture.close) {
      const close = button(["Close"], dialog);
      if (!close) throw new Error("Missing review close control");
      close.click();
      await until(() => !one('[role="dialog"]'), "review closed before next synthetic fixture");
    }
    results.push({
      path,
      sidecarReady,
      searchableReady,
      ...(fixture.sidecar ? { before } : {}),
      text,
      original,
      compared,
      lockedBeforeReview,
      amountGate,
      warning,
      storesUnchanged,
    });
  }
  return results;
}
try {
  const safety = process.env.WARAQAH_OCR_SAFETY_TEST === "1";
  const comparison = process.env.WARAQAH_OCR_COMPARE_TEST === "1";
  const fixtures = comparison
    ? [
        { variant: "baseline", language: "eng", close: true },
        { variant: "arabic", language: "ara", close: true },
        { variant: "mixed", language: "ara+eng", compare: true, close: true },
        { variant: "indic", language: "ara+eng", close: true },
      ]
    : [{ variant: "baseline", language: "ara+eng" }];
  if (safety) {
    fixtures.push({ variant: "indic-thousands", language: "ara+eng", close: true });
    for (const fixture of fixtures) {
      fixture.safety = true;
      fixture.pdfGate = process.env.WARAQAH_OCR_SEARCHABLE_TEST === "1";
    }
  }
  const sidecar = process.env.WARAQAH_OCR_SIDECAR_TEST === "1";
  const reviewed =
    "إجمالي الفاتورة INV-722 مبلغ ٢٤٫٧٥ ريال\nإجمالي AG-583 مبلغ ١٬٢٣٤٫٥٠ ريال\nRef Z-100 Amount ١٢٣٬٤٥٦٫٧٨";
  if (sidecar)
    fixtures.push({
      variant: "indic-thousands",
      language: "ara+eng",
      safety: true,
      sidecar: true,
      reviewed,
    });
  await enterScanner();
  const answer = await cdp("Runtime.evaluate", {
    expression: "(" + testReview.toString() + ")(" + JSON.stringify(fixtures) + ")",
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  assert.equal(answer.result.value.length, fixtures.length);
  for (const [index, fixture] of fixtures.entries()) {
    const result = answer.result.value[index];
    console.log(
      "Normal app OCR review synthetic test:",
      fixture.variant,
      JSON.stringify({
        ...result,
        before: undefined,
        ...(fixture.variant.startsWith("indic")
          ? {
              exactIndic: result.text.includes(
                fixture.variant === "indic-thousands" ? "١٬٢٣٤٫٥٠" : "٢٤٫٧٥",
              ),
            }
          : {}),
      }),
    );
    assert.match(result.path, /^#\/doc\//);
    assert.equal(result.warning, true);
    assert.equal(result.lockedBeforeReview, true);
    assert.equal(result.storesUnchanged, true);
    if (fixture.safety) assert.equal(result.amountGate, true);
    if (fixture.variant === "baseline") {
      assert.match(result.text, /AB-2049/);
      assert.match(result.text, /15\.50/);
    } else if (fixture.variant === "arabic") {
      assert.match(result.text.replace(/\p{Cf}/gu, ""), /فاتورة ضريبية/);
      assert.match(result.text.replace(/\p{Cf}/gu, ""), /رقم الفاتورة/);
    } else if (fixture.compare) {
      assert.equal(result.compared, true);
      assert.match(result.text, /AB-2049/);
      assert.match(result.original, /AB-2049/);
      // Do not claim financial accuracy or choose a winning source if either
      // layout makes a different amount. Exact results are recorded above.
    }
  }
  if (sidecar) {
    assert.equal(answer.result.value.at(-1).sidecarReady, true);
    const packageId = process.env.app_id;
    assert.equal(
      packageId,
      process.env.WARAQAH_OCR_SEARCHABLE_TEST === "1"
        ? "com.ahmedelmadni.waraqah.searchpdf"
        : "com.ahmedelmadni.waraqah.reviewtext",
    );
    const shell = (...args) => execFileSync("adb", ["shell", ...args], { encoding: "utf8" });
    assert.equal(
      shell("run-as", packageId, "ls", "cache").includes("reviewed-text"),
      false,
      "No file may be created before the explicit export action",
    );
    const click = await cdp("Runtime.evaluate", {
      expression: `(() => {
        const button = [...document.querySelectorAll("button")].find(el =>
          ["Export reviewed text (.txt)", "تصدير النص المُراجع (.txt)"].includes(el.textContent.trim()));
        if (!button || button.disabled) return false;
        button.click(); return true;
      })()`,
      returnByValue: true,
      userGesture: true,
    });
    assert.equal(click.result.value, true);
    let nativeChooser = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      const activities = shell("dumpsys", "activity", "activities");
      if (
        /mResumedActivity.*(?:ChooserActivity|ResolverActivity)|topResumedActivity.*(?:ChooserActivity|ResolverActivity)/.test(
          activities,
        )
      ) {
        nativeChooser = true;
        break;
      }
      await new Promise((done) => setTimeout(done, 500));
    }
    assert.equal(nativeChooser, true, "Actual native share chooser must open");
    const file = shell("run-as", packageId, "find", "cache/reviewed-text", "-type", "f").trim();
    assert.match(file, /^cache\/reviewed-text\/[a-f0-9-]+\/Waraqah-reviewed-page\.txt$/);
    const bytes = execFileSync("adb", ["exec-out", "run-as", packageId, "cat", file]);
    assert.deepEqual(
      bytes,
      Buffer.from(reviewed, "utf8"),
      "Native share cache file preserves exact reviewed bytes",
    );
    shell("input", "keyevent", "KEYCODE_BACK");
    await waitForValue(
      `[...document.querySelectorAll("button")].some(el =>
      ["Export reviewed text (.txt)", "تصدير النص المُراجع (.txt)"].includes(el.textContent.trim()) && !el.disabled)`,
      "return from cancelled native share",
    );
    const preserved = await cdp("Runtime.evaluate", {
      expression: `new Promise((resolve, reject) => {
        const request = indexedDB.open("memoscan");
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(["docs","pages","invoices"],"readonly");
          const docs = tx.objectStore("docs").getAll();
          const pages = tx.objectStore("pages").getAllKeys();
          const invoices = tx.objectStore("invoices").getAll();
          tx.oncomplete = () => {
            db.close();
            resolve({ stores: JSON.stringify([docs.result,pages.result,invoices.result]), text:document.querySelector('[role="dialog"] textarea').value, path:location.hash });
          };
          tx.onerror = () => reject(tx.error);
        };
      })`,
      returnByValue: true,
      awaitPromise: true,
    });
    assert.equal(
      preserved.result.value.stores,
      answer.result.value.at(-1).before,
      "Cancelled sharing must preserve local documents, pages and invoices",
    );
    assert.equal(preserved.result.value.text, reviewed);
    assert.equal(preserved.result.value.path, answer.result.value.at(-1).path);
    await cdp("Runtime.evaluate", {
      expression: `[...document.querySelectorAll("button")].find(el =>
          ["Export reviewed text (.txt)", "تصدير النص المُراجع (.txt)"].includes(el.textContent.trim())).click()`,
      returnByValue: true,
      userGesture: true,
    });
    const resolvable = shell(
      "cmd",
      "package",
      "query-activities",
      "--brief",
      "-a",
      "android.intent.action.SEND",
      "-t",
      "text/plain",
    );
    assert.match(
      resolvable,
      /com\.ahmedelmadni\.waraqah\.textqa\/\.TextReceiver/,
      "QA recipient must be resolvable for plain text sharing",
    );
    let recipient;
    let lastXml = "";
    let secondChooser = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      shell("uiautomator", "dump", "/sdcard/waraqah-text-qa-ui.xml");
      const xml = shell("cat", "/sdcard/waraqah-text-qa-ui.xml");
      lastXml = xml;
      const activities = shell("dumpsys", "activity", "activities");
      secondChooser ||=
        /mResumedActivity.*(?:ChooserActivity|ResolverActivity)|topResumedActivity.*(?:ChooserActivity|ResolverActivity)/.test(
          activities,
        );
      const node = xml.match(/<node[^>]+(?:text|content-desc)="TXT QA"[^>]*>/)?.[0];
      if (
        node &&
        /package="(?:android|com\.android\.intentresolver|com\.google\.android\.intentresolver)"/.test(
          node,
        )
      ) {
        const [x1, y1, x2, y2] =
          node
            .match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
            ?.slice(1)
            .map(Number) ?? [];
        if (x2 > x1 && y2 > y1) {
          recipient = [Math.round((x1 + x2) / 2), Math.round((y1 + y2) / 2)];
          break;
        }
      }
      // The text sharesheet initially presents a collapsed row of ranked targets.
      // Expand it by a real swipe, then scroll down the available app targets.
      if (secondChooser && (attempt === 2 || attempt === 7)) {
        const size = shell("wm", "size").match(/(\d+)x(\d+)\s*$/m);
        if (!size) throw new Error("Cannot determine screen size");
        const width = Number(size[1]),
          height = Number(size[2]);
        shell(
          "input",
          "swipe",
          String(Math.round(width / 2)),
          String(Math.round(height * 0.83)),
          String(Math.round(width / 2)),
          String(Math.round(height * 0.23)),
          "400",
        );
      }
      await new Promise((done) => setTimeout(done, 300));
    }
    if (!recipient)
      console.log("Synthetic chooser diagnostic:", {
        secondChooser,
        labels: [...lastXml.matchAll(/(?:text|content-desc)="([^"]+)"/g)]
          .map((m) => m[1])
          .slice(0, 40),
        packages: [...new Set([...lastXml.matchAll(/package="([^"]+)"/g)].map((m) => m[1]))],
      });
    assert.equal(secondChooser, true, "Native chooser must reopen after cancellation");
    assert.ok(recipient, "Independent synthetic recipient visible in expanded Android chooser");
    shell("input", "tap", ...recipient.map(String));
    let received = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      const log = execFileSync("adb", ["logcat", "-d", "-s", "WaraqahTextQA:I"], {
        encoding: "utf8",
      });
      if (log.includes("FAIL")) throw new Error("Independent receiver failed");
      if (log.includes("PASS exact UTF-8 via independent ContentResolver")) {
        received = true;
        break;
      }
      await new Promise((done) => setTimeout(done, 500));
    }
    assert.equal(
      received,
      true,
      "Independent receiver must read the exact UTF-8 file from content URI",
    );
    console.log(
      "OFFLINE_REVIEWED_TEXT_EXPORT_PASS: native chooser, cancel, independent receiver and exact UTF-8 for three amounts",
    );
  }
  if (process.env.WARAQAH_OCR_SEARCHABLE_TEST === "1") {
    const packageId = process.env.app_id;
    assert.equal(packageId, "com.ahmedelmadni.waraqah.searchpdf");
    const shell = (...args) => execFileSync("adb", ["shell", ...args], { encoding: "utf8" });
    shell("am", "start", "-n", packageId + "/.MainActivity");
    await cdp("Runtime.evaluate", {
      expression: `location.hash="#/scan";true`,
      returnByValue: true,
    });
    await waitForValue(
      `location.hash === "#/scan" && !!document.querySelector('input[type="file"][multiple]')`,
      "new synthetic invoice scan",
    );
    const accepted = await cdp("Runtime.evaluate", {
      expression:
        "(" +
        testReview.toString() +
        ")(" +
        JSON.stringify([
          { variant: "baseline", language: "eng", searchable: true, pdfGate: true },
        ]) +
        ")",
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    assert.equal(accepted.result.value[0].searchableReady, true);
    assert.equal(accepted.result.value[0].storesUnchanged, true);
    const result = await cdp("Runtime.evaluate", {
      expression: `(()=>{const b=[...document.querySelectorAll("button")].find(el=>["Share","مشاركة"].includes(el.textContent.trim()));if(!b||b.disabled)return false;b.click();return true;})()`,
      returnByValue: true,
      userGesture: true,
    });
    assert.equal(result.result.value, true);
    // The cache path becomes visible before Filesystem.writeFile finishes.
    // Wait for the real chooser, which is opened only after the plugin
    // resolves, and then read the complete bytes via base64 across adb.
    let chooser = false;
    for (let i = 0; i < 40; i++) {
      const activities = shell("dumpsys", "activity", "activities");
      if (
        /mResumedActivity.*(?:ChooserActivity|ResolverActivity)|topResumedActivity.*(?:ChooserActivity|ResolverActivity)/.test(
          activities,
        )
      ) {
        chooser = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    assert.equal(chooser, true, "Native PDF share must open after the file is written");
    const file = shell(
      "run-as",
      packageId,
      "find",
      "cache",
      "-maxdepth",
      "1",
      "-name",
      "*.pdf",
    ).trim();
    assert.match(file, /^cache\/[^\n]+\.pdf$/);
    const quoted = "'" + file.replaceAll("'", "'\\''") + "'";
    const size = Number(shell("run-as", packageId, "stat", "-c", "%s", quoted).trim());
    const encoded = shell("run-as", packageId, "base64", quoted).replace(/\s+/g, "");
    assert.match(encoded, /^[A-Za-z0-9+/]+={0,2}$/);
    const raw = Buffer.from(encoded, "base64");
    assert.equal(raw.byteLength, size, "ADB must read every byte of the actual cache file");
    assert.match(raw.subarray(0, 8).toString("ascii"), /^%PDF-1\./);
    assert.match(raw.subarray(-128).toString("ascii"), /%%EOF\s*$/);
    const evidence = join(process.env.RUNNER_TEMP ?? "/tmp", "pdf-reader-evidence");
    await mkdir(evidence, { recursive: true });
    await writeFile(join(evidence, "android-ui-export.pdf"), raw);
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const loading = getDocument({ data: new Uint8Array(raw) });
    const pdf = await loading.promise;
    assert.equal(pdf.numPages, 1);
    const content = await (await pdf.getPage(1)).getTextContent();
    const texts = content.items.map((i) => i.str ?? "").join(" ");
    assert.match(texts, /AB-2049/);
    assert.match(texts, /15\.50/);
    await loading.destroy();
    shell("input", "keyevent", "KEYCODE_BACK");
    await waitForValue(
      `[...document.querySelectorAll("button")].some(b=>["Share","مشاركة"].includes(b.textContent.trim())&&!b.disabled)`,
      "cancelled PDF share retains document",
    );
    console.log("OFFLINE_SEARCHABLE_PDF_APP_PASS", texts);
  }
} finally {
  ws.close();
}
