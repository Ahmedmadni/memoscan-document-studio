import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const APP = "com.ahmedelmadni.waraqah.pdfunderqa";
const RECEIVER = "com.ahmedelmadni.waraqah.pdfqa";
const TAG = "WARAQAH_QA_PDF";
const NAME = "اختبار-ورقة";
const PORT = 9227;
const dir = process.argv[2];
const files = [..."ABC"].map((label) => ({
  name: `Waraqah-QA-${label}.png`,
  png: readFileSync(`${dir}/Waraqah-QA-${label}.png`).toString("base64"),
}));
function shell(...args) {
  return execFileSync("adb", args, {
    encoding: "utf8",
    timeout: 17000,
    stdio: ["ignore", "pipe", "pipe"],
  }).replaceAll("\r", "");
}
assert.equal(process.env.GITHUB_ACTIONS, "true");
assert.equal(shell("shell", "getprop", "ro.kernel.qemu").trim(), "1");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, description, timeout = 12000) {
  const end = Date.now() + timeout;
  let last;
  do {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await wait(300);
  } while (Date.now() < end);
  throw new Error(description + (last ? ": " + last.message : ""));
}
function logs() {
  return shell("logcat", "-d", "-s", TAG + ":I", "*:S");
}
function diagnose(message) {
  if (/\bFAIL\b/.test(message))
    throw new Error(message.split("\n").find((s) => /\bFAIL\b/.test(s)));
}
function foreground(packageName) {
  return shell("shell", "dumpsys", "activity", "activities")
    .split("\n")
    .some((s) => /mResumedActivity|topResumedActivity/.test(s) && s.includes(packageName));
}
async function connect() {
  const pid = await until(() => shell("shell", "pidof", APP).trim(), "no app process");
  shell("forward", `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid.split(/\s+/)[0]}`);
  const info = await until(
    async () => {
      const r = await fetch(`http://127.0.0.1:${PORT}/json`, {
        signal: AbortSignal.timeout(2500),
      }).then((r) => r.json());
      return r.find(
        (t) => t.type === "page" && t.url.startsWith("https://localhost") && t.webSocketDebuggerUrl,
      );
    },
    "missing isolated app WebView",
    25000,
  );
  const url = new URL(info.webSocketDebuggerUrl);
  assert.equal(url.hostname, "127.0.0.1");
  const socket = new WebSocket(url);
  const pending = new Map();
  let id = 0;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    const pair = pending.get(message.id);
    if (!pair) return;
    pending.delete(message.id);
    clearTimeout(pair.timer);
    if (message.error) pair.reject(new Error(message.error.message));
    else pair.resolve(message.result);
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("CDP socket timeout")), 4000);
    socket.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    socket.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        reject(new Error("CDP socket error"));
      },
      { once: true },
    );
  });
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      const timer = setTimeout(() => {
        pending.delete(n);
        reject(new Error("CDP method timeout: " + method));
      }, 7500);
      pending.set(n, { resolve, reject, timer });
      socket.send(JSON.stringify({ id: n, method, params }));
    });
  const evalIn = async (fn, ...args) => {
    const r = await call("Runtime.evaluate", {
      expression: `(${fn.toString()})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails)
      throw new Error(r.exceptionDetails.exception?.description ?? "WebView evaluate failure");
    return r.result.value;
  };
  return { evalIn, close: () => socket.close() };
}
function buttonNamed(name) {
  const b = [...document.querySelectorAll("button,[role=menuitem]")].find((el) => {
    const label = el.getAttribute("aria-label") || el.textContent.trim();
    return label === name && !el.disabled && el.getAttribute("aria-disabled") !== "true";
  });
  if (!b) return false;
  b.click();
  return true;
}
async function click(p, name) {
  return until(() => p.evalIn(buttonNamed, name), "missing button " + name);
}
async function previous(p, pageNumber) {
  const toggled = await until(
    () =>
      p.evalIn((name) => {
        const b = [...document.querySelectorAll("button")].find(
          (n) => n.getAttribute("aria-label") === name && !n.disabled,
        );
        if (!b) return false;
        // Radix menu button opens from pointerdown, not a synthetic click.
        b.dispatchEvent(
          new PointerEvent("pointerdown", { button: 0, pointerType: "mouse", bubbles: true }),
        );
        return true;
      }, `Page options ${pageNumber}`),
    "page menu " + pageNumber,
  );
  assert.ok(toggled);
  await click(p, "Move earlier");
}
async function thumbOrder(p, expected) {
  await until(
    () =>
      p.evalIn(async (expected) => {
        const cards = [...document.querySelectorAll("li button[aria-label^='Edit '] img")];
        if (cards.length !== 3 || cards.some((im) => !im.complete || !im.naturalWidth))
          return false;
        const values = cards
          .map((im) => {
            const c = document.createElement("canvas");
            c.width = 40;
            c.height = 40;
            const g = c.getContext("2d");
            g.drawImage(im, 0, 0, 40, 40);
            const d = g.getImageData(0, 0, 40, 40).data,
              k = [0, 0, 0];
            for (let i = 0; i < d.length; i += 4) {
              const [r, bg, b] = d.slice(i, i + 3);
              if (r > 105 && r - bg > 45 && r - b > 45) k[0]++;
              if (bg > 105 && bg - r > 45 && bg - b > 45) k[1]++;
              if (b > 105 && b - r > 45 && b - bg > 45) k[2]++;
            }
            const ix = k.indexOf(Math.max(...k));
            return k[ix] > 90 ? "ABC"[ix] : "?";
          })
          .join("");
        return values === expected;
      }, expected),
    "incorrect page thumbnails " + expected,
  );
}
const resolverPackages = new Set([
  "android",
  "com.android.intentresolver",
  "com.google.android.intentresolver",
]);
function chooserFromActivities(raw) {
  // Match the same resumed Activity format verified by the diagnostic run.
  // API 35 can print qualifiers after the class rather than a bare component.
  for (const line of raw.split("\n")) {
    if (!/mResumedActivity|topResumedActivity/.test(line)) continue;
    const pkg = [...resolverPackages].find((value) => line.includes(" " + value + "/"));
    const kind = line.match(/(?:ChooserActivity|ResolverActivity)/)?.[0];
    if (pkg && kind) return pkg + "/" + kind;
  }
  return "";
}
function trustedChooserForeground() {
  return chooserFromActivities(shell("shell", "dumpsys", "activity", "activities"));
}
function nativeIntentObservation() {
  return (
    shell("logcat", "-d", "-s", "WARAQAH_QA_CHOOSER:I", "*:S")
      .split("\n")
      .filter((line) => line.includes("QA_SHARESHEET "))
      .at(-1) ?? ""
  );
}
async function waitForChooserForeground(previous) {
  let last = "";
  return until(
    () => {
      const observed = trustedChooserForeground();
      const intent = nativeIntentObservation();
      const stable =
        observed &&
        observed === last &&
        intent !== previous &&
        /send=true pdf=true stream=true grant=true/.test(intent);
      last = observed;
      return stable ? observed : false;
    },
    "did not observe the actual Waraqah PDF sharing intent and stable system chooser",
    22000,
  );
}
function chooserObservation(xml) {
  const nodes = xml.match(/<node\b[^>]*>/g) ?? [];
  const trusted = nodes.filter((n) => resolverPackages.has(n.match(/package="([^"]+)"/)?.[1]));
  const hasResource = (id) => trusted.some((n) => n.includes(":id/" + id + '"'));
  const labels = nodes.filter((n) => /(?:text|content-desc)="Waraqah PDF QA"/.test(n));
  return {
    resolverNodes: trusted.length,
    resolverLayout: {
      recycler: hasResource("resolver_list") || hasResource("chooser_grid"),
      profileTabs: hasResource("profile_pager") || hasResource("profile_tabhost"),
      preview: hasResource("content_preview_container"),
      expandButton: hasResource("expand_button"),
      scrollable: trusted.some((n) => n.includes('scrollable="true"')),
    },
    exactLabelNodes: labels.length,
    exactLabelInResolver: labels.filter((n) =>
      resolverPackages.has(n.match(/package="([^"]+)"/)?.[1]),
    ).length,
  };
}
async function shareDiagnostics(p, observation) {
  const safe = async (fn) => {
    try {
      return await fn();
    } catch {
      return null;
    }
  };
  const pdfRecipientResolves = await safe(() =>
    shell(
      "shell",
      "cmd",
      "package",
      "query-activities",
      "--brief",
      "-a",
      "android.intent.action.SEND",
      "-c",
      "android.intent.category.DEFAULT",
      "-t",
      "application/pdf",
    ).includes(RECEIVER + "/"),
  );
  const foregroundState = await safe(() => {
    const resumed = shell("shell", "dumpsys", "activity", "activities")
      .split("\n")
      .filter((line) => /mResumedActivity|topResumedActivity/.test(line));
    return {
      underTest: resumed.some((line) => line.includes(APP + "/")),
      knownChooser: resumed.some(
        (line) =>
          [...resolverPackages].some((pkg) => line.includes(" " + pkg + "/")) &&
          /ChooserActivity|ResolverActivity/.test(line),
      ),
    };
  });
  const bridge = await safe(() => {
    const entries = shell(
      "logcat",
      "-d",
      "-t",
      "800",
      "-s",
      "Capacitor:V",
      "Capacitor/Plugin:V",
      "*:S",
    );
    return {
      shareCall: /pluginId:\s*Share\b[^\n]*methodName:\s*share\b/i.test(entries),
      fileUrlLogged: /(?:pluginId:\s*Share\b|\bShare\b)[^\n]*file:\/\//i.test(entries),
      providerPathError:
        /couldn.t find meta-data for provider|failed to find configured root/i.test(entries),
      unsupportedUrlError: /only supports sharing|unsupported (?:url|mime)/i.test(entries),
      noTargetError: /ActivityNotFoundException|No Activity found to handle Intent/i.test(entries),
    };
  });
  const exposedIntent = await safe(() => {
    // Android often prints only the outer CHOOSER intent. Report evidence that
    // is present, not an inferred inner MIME from a missing Intent extra.
    const entries = shell("shell", "dumpsys", "activity", "activities")
      .split("\n")
      .filter(
        (line) =>
          /\bIntent \{/.test(line) &&
          [...resolverPackages].some((pkg) => line.includes("cmp=" + pkg + "/")) &&
          /ChooserActivity|ResolverActivity/.test(line),
      );
    return {
      recordExposed: entries.length > 0,
      chooserAction: entries.some((line) => /act=android\.intent\.action\.CHOOSER\b/.test(line)),
      sendAction: entries.some((line) => /act=android\.intent\.action\.SEND\b/.test(line)),
      pdfMime: entries.some((line) => /typ=application\/pdf(?:\s|\})/.test(line)),
    };
  });
  const shareUnavailableToast = await safe(() =>
    p.evalIn(() =>
      (window.qaToasts ?? []).some((t) => /shar(?:e|ing)[^.]*unavailable|cannot share/i.test(t)),
    ),
  );
  console.log(
    "DIAG redacted native Share",
    JSON.stringify({
      pdfRecipientResolves,
      foregroundState,
      observation,
      bridge,
      shareUnavailableToast,
      exposedIntent,
    }),
  );
}
function nativeChooserControl(xml, labelPattern, allowClickParent) {
  const nodes = xml.match(/<node\b[^>]*>/g) ?? [];
  for (const node of nodes) {
    const pkg = node.match(/package="([^"]+)"/)?.[1];
    if (!resolverPackages.has(pkg) || !labelPattern.test(node)) continue;
    if (node.includes('enabled="false"') || node.includes('visible-to-user="false"')) continue;
    // The native row may own its child TextView's click; use its visible bounds.
    if (!allowClickParent && !node.includes('clickable="true"')) continue;
    const [x1, y1, x2, y2] =
      node
        .match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
        ?.slice(1)
        .map(Number) ?? [];
    if (x2 > x1 && y2 > y1) return [Math.round((x1 + x2) / 2), Math.round((y1 + y2) / 2)];
  }
  return null;
}
function expandObservedPortraitChooser(expected) {
  assert.equal(trustedChooserForeground(), expected);
  const dims = [...shell("shell", "wm", "size").matchAll(/size:\s*(\d+)x(\d+)/gi)].at(-1);
  const width = Number(dims?.[1]);
  const height = Number(dims?.[2]);
  assert.ok(width > 0 && height > width * 1.5, "expected the verified portrait emulator geometry");
  // The CI screenshot for this exact emulator profile shows the compact
  // chooser's centered drag handle at 47% of the display. No documented
  // accessible expand node was exposed. Swipe up on that system surface
  // only, never tap guessed coordinates or a fixed recipient position.
  const x = Math.round(width * 0.5);
  shell(
    "shell",
    "input",
    "swipe",
    String(x),
    String(Math.round(height * 0.475)),
    String(x),
    String(Math.round(height * 0.17)),
    "500",
  );
  assert.equal(trustedChooserForeground(), expected);
}
async function openChooser(p, { targetRequired = true } = {}) {
  const previous = nativeIntentObservation();
  await click(p, "Share");
  let observation = null;
  let expanded = false;
  try {
    const expected = await waitForChooserForeground(previous);
    if (!targetRequired) return expected;
    return await until(
      () => {
        if (trustedChooserForeground() !== expected) return false;
        // Don't reuse an earlier UI dump when UiAutomator times out.
        const location = "/sdcard/waraqah-pdf-qa-ui.xml";
        let xml = "";
        try {
          shell("shell", "rm", "-f", location);
          shell("shell", "uiautomator", "dump", location);
          xml = shell("shell", "cat", location);
        } catch {
          // A collapsed animated panel may never produce stable XML.
          // The same verified foreground and PDF intent still protect expansion.
        }
        observation = chooserObservation(xml);
        if (trustedChooserForeground() !== expected) return false;
        const recipient = nativeChooserControl(xml, /(?:text|content-desc)="Waraqah PDF QA"/, true);
        if (recipient) return recipient;
        if (!expanded) {
          expanded = true;
          const control = nativeChooserControl(xml, /resource-id="[^"]*:id\/expand_button"/, false);
          if (control) shell("shell", "input", "tap", ...control.map(String));
          else expandObservedPortraitChooser(expected);
        }
        return false;
      },
      "native Android Sharesheet did not show the no-network QA recipient",
      65000,
    );
  } catch (error) {
    console.log("DIAG native intent", nativeIntentObservation() || "no new intent logged");
    // The screenshot contains only synthetic QA fixtures; never ship APK on failure.
    try {
      const snapshot = execFileSync("adb", ["exec-out", "screencap", "-p"], { timeout: 5000 });
      writeFileSync(`${process.env.RUNNER_TEMP}/waraqah-pdf-chooser-failure.png`, snapshot);
    } catch {
      // Keep the original failure.
    }
    await shareDiagnostics(p, observation);
    throw error;
  }
}
async function cancelNativeShare(expected) {
  const launch = nativeIntentObservation().match(/QA_SHARESHEET (\d+) .*request=(\d+)\s*$/);
  assert.ok(launch, "missing actual test chooser request");
  const recentResult = () =>
    shell("logcat", "-d", "-s", "WARAQAH_QA_CHOOSER:I", "*:S")
      .split("\n")
      .findLast((line) => {
        const result = line.match(/QA_SHARE_RESULT (\d+) request=(\d+) canceled=(?:true|false)$/);
        return result && result[2] === launch[2] && Number(result[1]) > Number(launch[1]);
      }) ?? "";
  const focusedApp = () =>
    shell("shell", "dumpsys", "window", "windows")
      .split("\n")
      .some((line) => /mCurrentFocus=Window\{/.test(line) && line.includes(" " + APP + "/"));
  assert.equal(trustedChooserForeground(), expected);
  shell("shell", "input", "keyevent", "KEYCODE_BACK");
  let secondBack = false;
  const firstBack = Date.now();
  try {
    await until(
      () => {
        const chooser = trustedChooserForeground();
        const result = recentResult();
        if (result) {
          assert.match(result, /canceled=true$/, "native chooser result was not cancel");
          return (foreground(APP) || focusedApp()) && !chooser;
        }
        // One repeat is allowed only while the same proven system chooser is
        // still up and before Android has returned any actual result.
        if (!secondBack && chooser === expected && Date.now() - firstBack > 2500) {
          secondBack = true;
          shell("shell", "input", "keyevent", "KEYCODE_BACK");
        }
        return false;
      },
      "Android did not report a real cancellation and return to the verified app",
      23000,
    );
  } catch (error) {
    try {
      const snapshot = execFileSync("adb", ["exec-out", "screencap", "-p"], { timeout: 5000 });
      writeFileSync(`${process.env.RUNNER_TEMP}/waraqah-pdf-chooser-failure.png`, snapshot);
    } catch {
      // Keep the original failure.
    }
    console.log(
      "DIAG cancel",
      JSON.stringify({
        stillSameChooser: trustedChooserForeground() === expected,
        appForeground: foreground(APP),
        appWindowFocused: focusedApp(),
        nativeResult: recentResult(),
        secondBack,
      }),
    );
    throw error;
  }
}
async function receive(slot, button) {
  shell("shell", "input", "tap", ...button.map(String));
  await until(
    () => {
      const v = logs();
      diagnose(v);
      return v.includes("READY slot=" + slot + " descriptorHeld=true");
    },
    "recipient not launched " + slot,
    12000,
  );
}
function allowLateRead(slot) {
  // Test-only receiver declared debuggable and is never the product.
  shell("shell", "run-as", RECEIVER, "mkdir", "-p", "files");
  shell("shell", "run-as", RECEIVER, "touch", "files/read-" + slot);
}
function proof(slot, order) {
  const log = logs();
  diagnose(log);
  const prefix = `PASS slot=${slot} order=${order} `;
  const line = log.split("\n").find((entry) => entry.includes(prefix));
  if (!line) return false;
  const receipt = shell("shell", "run-as", RECEIVER, "cat", "files/receipt-" + slot).trim();
  assert.equal(
    receipt,
    line.slice(line.indexOf(prefix)),
    "atomic recipient receipt differs from Android log",
  );
  const match = receipt.match(/bytes=(\d+) pdfSha=([0-9a-f]{64}) uriSha=([0-9a-f]{64})$/);
  assert.ok(match);
  return { bytes: Number(match[1]), pdfSha: match[2], uriSha: match[3] };
}
async function ready(p) {
  await until(
    () =>
      p.evalIn(() =>
        [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Share"),
      ),
    "missing ready PDF",
  );
}
let p;
try {
  assert.ok(
    !/READY slot=|PASS slot=/.test(logs()),
    "expected a fresh synthetic emulator with no previous recipient state",
  );
  shell("shell", "am", "start", "-W", "-n", APP + "/.MainActivity");
  p = await connect();
  await p.evalIn(() => {
    localStorage.setItem("waraqah.lang", "en");
    location.hash = "#/scan";
    return true;
  });
  await p.evalIn(() => {
    setTimeout(() => location.reload(), 30);
    return true;
  });
  await until(
    () =>
      p.evalIn(
        () =>
          location.hash.includes("/scan") &&
          document.querySelector("input[type=file][multiple]") &&
          document.documentElement.lang === "en",
      ),
    "English installed scanner did not start",
    30000,
  );
  const selected = await p.evalIn((items) => {
    const input = document.querySelector("input[type=file][multiple]");
    const bag = new DataTransfer();
    for (const item of items) {
      const data = Uint8Array.from(atob(item.png), (c) => c.charCodeAt(0));
      bag.items.add(new File([data], item.name, { type: "image/png" }));
    }
    input.files = bag.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return bag.files.length;
  }, files);
  assert.equal(selected, 3);
  await thumbOrder(p, "ABC");
  const hash = await p.evalIn(() => location.hash);
  assert.match(hash, /^#\/doc\//);
  assert.ok(
    await p.evalIn((name) => {
      const input = document.querySelector('input[aria-label="Document name"]');
      input.focus();
      input.value = name;
      input.blur();
      return true;
    }, NAME),
  );
  await previous(p, 3);
  await thumbOrder(p, "ACB");
  await previous(p, 2);
  await thumbOrder(p, "CAB");
  await click(p, "Create PDF");
  await ready(p);
  await p.evalIn(() => {
    window.qaToasts = [];
    new MutationObserver(() => {
      for (const x of document.querySelectorAll("[data-sonner-toast]"))
        window.qaToasts.push(x.textContent.trim());
    }).observe(document.body, { childList: true, subtree: true });
    return true;
  });
  const cancelChooser = await openChooser(p, { targetRequired: false });
  console.log("PASS trusted native Android chooser opened before Back");
  await cancelNativeShare(cancelChooser);
  await wait(800);
  const toasts = await p.evalIn(() => window.qaToasts);
  assert.ok(
    Array.isArray(toasts) && !toasts.some((t) => /(^|\s)Shared(\s|$)/i.test(t)),
    "cancel unexpectedly reported success",
  );
  assert.ok(!logs().includes("READY slot="), "cancel delivered a recipient intent");
  await thumbOrder(p, "CAB");
  await ready(p);
  console.log(
    "PASS native chooser Back did not send or toast success; the ready PDF and CAB three-page draft remained",
  );
  await receive(1, await openChooser(p));
  // Leave first receiver Activity and its read grant alive while putting Waraqah
  // in front, generate a different PDF under the same name, then open both grants.
  shell("shell", "am", "start", "-W", "-n", APP + "/.MainActivity");
  await until(() => foreground(APP), "Waraqah did not return over delayed receiver");
  await thumbOrder(p, "CAB");
  await previous(p, 2);
  await thumbOrder(p, "ACB");
  await until(
    () =>
      p.evalIn(
        () =>
          ![...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Share"),
      ),
    "old PDF was not invalidated after reorder",
  );
  await click(p, "Create PDF");
  await ready(p);
  await receive(2, await openChooser(p));
  allowLateRead(1);
  allowLateRead(2);
  const one = await until(
    () => proof(1, "CAB"),
    "initial PDF did not survive later same-name share",
    19000,
  );
  const two = await until(() => proof(2, "ACB"), "later same-name PDF did not render ACB", 19000);
  assert.notEqual(one.pdfSha, two.pdfSha);
  assert.notEqual(one.uriSha, two.uriSha);
  console.log(
    "PASS both Android-granted Arabic same-name PDFs remained readable after the second share; page order CAB vs ACB",
  );
  p.close();
  p = null;
  shell("shell", "am", "force-stop", APP);
  shell("shell", "am", "start", "-W", "-n", APP + "/.MainActivity");
  p = await connect();
  await p.evalIn((hash) => {
    location.hash = hash;
    return true;
  }, hash);
  await thumbOrder(p, "ACB");
  assert.equal(
    await p.evalIn(() => document.querySelector('input[aria-label="Document name"]')?.value),
    NAME,
  );
  await click(p, "Create PDF");
  await ready(p);
  await receive(3, await openChooser(p));
  allowLateRead(3);
  await until(() => proof(3, "ACB"), "reopened document did not render ACB", 19000);
  console.log(
    "PASS restart retained Arabic-named document, three-page order, and native PDF reception",
  );
} finally {
  p?.close();
  try {
    shell("forward", "--remove", `tcp:${PORT}`);
  } catch {
    /* an earlier assertion may have prevented forwarding */
  }
}
