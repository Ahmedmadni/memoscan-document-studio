import assert from "node:assert/strict";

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

async function testReview() {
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
  const image = document.createElement("canvas");
  image.width = 1600;
  image.height = 1200;
  const pen = image.getContext("2d");
  pen.fillStyle = "white";
  pen.fillRect(0, 0, 1600, 1200);
  pen.fillStyle = "black";
  pen.font = "bold 132px sans-serif";
  pen.fillText("Invoice AB-2049", 150, 440);
  pen.fillText("Total 15.50", 150, 740);
  const pixels = await new Promise((resolve) => image.toBlob(resolve));
  const transfer = new DataTransfer();
  transfer.items.add(new File([pixels], "synthetic-ocr-invoice.png", { type: "image/png" }));
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => /^#\/doc\/[^/?#]+/.test(location.hash), "saved native document route");
  const actions = await until(() => button(["Page options 1", "خيارات الصفحة 1"]), "page actions");
  const before = await snapshot();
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
  const languages = one("select", dialog);
  languages.value = "ara+eng";
  languages.dispatchEvent(new Event("change", { bubbles: true }));
  const extract = await until(
    () => button(["Extract text on device", "استخراج النص على الجهاز"], dialog),
    "extract action",
  );
  extract.click();
  const field = await until(() => {
    const error = one('[role="alert"]', dialog);
    if (error) throw new Error("Recognition reported: " + error.textContent);
    return one("textarea", dialog);
  }, "recognized app text");
  const copy = button(["Copy reviewed text", "نسخ النص الذي راجعته"], dialog);
  const lockedBeforeReview = Boolean(copy?.disabled);
  return {
    path: location.hash,
    text: field.value,
    lockedBeforeReview,
    warning,
    storesUnchanged: (await snapshot()) === before,
  };
}
try {
  await enterScanner();
  const answer = await cdp("Runtime.evaluate", {
    expression: "(" + testReview.toString() + ")()",
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  });
  const result = answer.result.value;
  console.log("Normal app OCR review synthetic test:", JSON.stringify(result));
  assert.match(result.path, /^#\/doc\//);
  assert.match(result.text, /AB-2049/);
  assert.match(result.text, /15\.50/);
  assert.equal(result.warning, true);
  assert.equal(result.lockedBeforeReview, true);
  assert.equal(result.storesUnchanged, true);
} finally {
  ws.close();
}
