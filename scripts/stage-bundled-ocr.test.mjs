import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./stage-bundled-ocr.mjs", import.meta.url));

test("rejects a tampered package without writing asset output", () => {
  const work = mkdtempSync(join(tmpdir(), "ocr-integrity-test-"));
  try {
    const output = join(work, "ocr");
    writeFileSync(join(work, "tesseract.js-7.0.0.tgz"), "tampered");
    const result = spawnSync(process.execPath, [script, work, output], { encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /OCR_ASSET_CHECKSUM_MISMATCH: tesseract\.js-7\.0\.0\.tgz/);
    assert.equal(existsSync(output), false);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("does not overwrite an existing OCR staging directory", () => {
  const work = mkdtempSync(join(tmpdir(), "ocr-output-test-"));
  try {
    const output = join(work, "ocr");
    mkdirSync(output);
    const result = spawnSync(process.execPath, [script, work, output], { encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /OCR output directory already exists/);
    assert.equal(existsSync(output), true);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
