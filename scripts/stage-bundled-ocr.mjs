import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const worker = "tesseract.js-7.0.0.tgz";
const core = "tesseract.js-core-7.0.0.tgz";
const pins = [
  [
    worker,
    "sha512",
    "base64",
    "exPBkd+z+wM1BuMkx/Bjv43OeLBxhL5kKWsz/9JY+DXcXdiBjiAch0V49QR3oAJqCaL5qURE0vx9Eo+G5YE7mA==",
  ],
  [
    core,
    "sha512",
    "base64",
    "WnNH518NzmbSq9zgTPeoF8c+xmilS8rFIl1YKbk/ptuuc7p6cLNELNuPAzcmsYw450ca6bLa8j3t0VAtq435Vw==",
  ],
  [
    "ara.traineddata",
    "sha256",
    "hex",
    "e3206d3dc87fd50c24a0fb9f01838615911d25168f4e64415244b67d2bb3e729",
  ],
  [
    "eng.traineddata",
    "sha256",
    "hex",
    "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2",
  ],
  ["LICENSE", "sha256", "hex", "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"],
];

const [input, output] = process.argv.slice(2);
if (!input || !output)
  throw new Error("Usage: node scripts/stage-bundled-ocr.mjs INPUT_DIR NEW_OUTPUT_DIR");
const destination = resolve(output);
if (existsSync(destination)) throw new Error("OCR output directory already exists");
for (const [file, algorithm, encoding, expected] of pins) {
  const actual = createHash(algorithm)
    .update(readFileSync(join(input, file)))
    .digest(encoding);
  if (actual !== expected) throw new Error(`OCR_ASSET_CHECKSUM_MISMATCH: ${file}`);
}

function extract(archive, member) {
  return execFileSync("tar", ["-xOf", resolve(input, archive), `package/${member}`], {
    maxBuffer: 20 * 1024 * 1024,
  });
}

mkdirSync(dirname(destination), { recursive: true });
const stage = mkdtempSync(join(dirname(destination), ".ocr-stage-"));
function save(relative, bytes) {
  const filename = join(stage, relative);
  mkdirSync(dirname(filename), { recursive: true });
  writeFileSync(filename, bytes);
}

try {
  save("worker.min.js", extract(worker, "dist/worker.min.js"));
  save("worker.min.js.LICENSE.txt", extract(worker, "dist/worker.min.js.LICENSE.txt"));
  save("licenses/tesseract.js.LICENSE.md", extract(worker, "LICENSE.md"));
  save("licenses/tesseract.js-core.LICENSE", extract(core, "LICENSE"));
  save("licenses/tessdata_fast.LICENSE", readFileSync(join(input, "LICENSE")));
  for (const variant of ["lstm", "simd-lstm", "relaxedsimd-lstm"]) {
    for (const extension of ["wasm", "wasm.js"]) {
      const filename = `tesseract-core-${variant}.${extension}`;
      save(`core/${filename}`, extract(core, filename));
    }
  }
  for (const lang of ["ara", "eng"]) {
    save(
      `lang/${lang}.traineddata.gz`,
      gzipSync(readFileSync(join(input, `${lang}.traineddata`)), { level: 9 }),
    );
  }
  renameSync(stage, destination);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
