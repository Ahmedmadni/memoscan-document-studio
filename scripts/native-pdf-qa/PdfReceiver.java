package com.ahmedelmadni.waraqah.pdfqa;
import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.util.Log;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;

/** CI-only separate app. Not linked to, distributed with, or assumed trusted by Waraqah. */
public final class PdfReceiver extends Activity {
  static final String TAG = "WARAQAH_QA_PDF";
  static final String NAME = "اختبار-ورقة.pdf";
  static final String MIME = "application/pdf";
  static final int MAX_BYTES = 16 * 1024 * 1024;
  static void check(boolean value, String description) {
    if (!value) throw new IllegalArgumentException(description);
  }
  @Override public void onCreate(Bundle state) {
    super.onCreate(state);
    if (state != null) { finish(); return; }
    // Separate test-only app. Host opens each read gate only after the next same-name share is staged.
    new Handler(Looper.getMainLooper()).postDelayed(() -> {
      new Thread(() -> {
        int slot = 0;
        try {
          slot = allocateSlot();
          final Uri uri = verifyDelivery(getIntent());
          final ParcelFileDescriptor fd = getContentResolver().openFileDescriptor(uri, "r");
          check(fd != null, "recipient can open provider");
          // URI permission belongs to the receiving Activity. Hold the genuine
          // descriptor while staging another file, but do not read one byte yet.
          try (InputStream input = new ParcelFileDescriptor.AutoCloseInputStream(fd)) {
            Log.i(TAG, "READY slot=" + slot + " descriptorHeld=true");
            final File gate = new File(getFilesDir(), "read-" + slot);
            final long deadline = android.os.SystemClock.elapsedRealtime() + 65000;
            while (!gate.isFile() && android.os.SystemClock.elapsedRealtime() < deadline) Thread.sleep(200);
            check(gate.isFile(), "bounded read gate");
            verifyLateBytes(input, uri, slot);
          }
        }
        catch (Throwable issue) {
          // Emit fixed assertion labels or a class only; no URI or file text.
          String name = issue instanceof IllegalArgumentException ? issue.getMessage() : issue.getClass().getSimpleName();
          Log.e(TAG, "FAIL slot=" + slot + " phase=" + name);
        } finally { runOnUiThread(this::finish); }
      }, "pdf-fixture-read").start();
    }, 1500L);
  }
  private int allocateSlot() throws Exception {
    for (int i = 1; i <= 3; i++) if (new File(getFilesDir(), "slot-" + i).createNewFile()) return i;
    throw new IllegalArgumentException("unexpected extra receiver invocation");
  }
  @SuppressWarnings("deprecation") private Uri verifyDelivery(Intent intent) throws Exception {
    check(Intent.ACTION_SEND.equals(intent.getAction()), "action");
    check(MIME.equals(intent.getType()), "intent MIME");
    check((intent.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0, "read grant");
    final Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
    check(uri != null && "content".equals(uri.getScheme()), "content URI");
    check("com.ahmedelmadni.waraqah.pdfunderqa.fileprovider".equals(uri.getAuthority()), "Waraqah authority");
    check(MIME.equals(getContentResolver().getType(uri)), "provider MIME");
    try (Cursor row = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
      check(row != null && row.moveToFirst() && NAME.equals(row.getString(0)), "visible Arabic filename");
    }

    return uri;
  }
  private void verifyLateBytes(InputStream input, Uri uri, int slot) throws Exception {
    final File file = File.createTempFile("synthetic-", ".pdf", getCacheDir());
    try {
      final byte[] head = new byte[5];
      int headerBytes = 0, total = 0;
      final MessageDigest digest = MessageDigest.getInstance("SHA-256");
      try (FileOutputStream output = new FileOutputStream(file)) {
        final byte[] chunk = new byte[8192];
        for (int n; (n = input.read(chunk)) != -1;) {
          check(total + n <= MAX_BYTES, "fixture size");
          if (headerBytes < head.length) {
            int count = Math.min(n, head.length - headerBytes);
            System.arraycopy(chunk, 0, head, headerBytes, count);
            headerBytes += count;
          }
          output.write(chunk, 0, n);
          digest.update(chunk, 0, n);
          total += n;
        }
      }
      check(Arrays.equals(head, "%PDF-".getBytes(StandardCharsets.US_ASCII)), "PDF magic");
      check(total > 1024, "nonempty PDF");
      final StringBuilder order = new StringBuilder();
      try (ParcelFileDescriptor descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
           PdfRenderer pdf = new PdfRenderer(descriptor)) {
        check(pdf.getPageCount() == 3, "page count");
        for (int i = 0; i < 3; i++) {
          try (PdfRenderer.Page page = pdf.openPage(i)) {
            final Bitmap bitmap = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888);
            try {
              bitmap.eraseColor(Color.WHITE);
              page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
              order.append(fixtureMark(bitmap));
            } finally { bitmap.recycle(); }
          }
        }
      }
      check((slot == 1 ? "CAB" : "ACB").contentEquals(order), "raster page order");
      String pdfSha = hex(digest.digest());
      String uriSha = hex(MessageDigest.getInstance("SHA-256")
          .digest(uri.toString().getBytes(StandardCharsets.UTF_8)));
      String proof = "PASS slot=" + slot + " order=" + order + " bytes=" + total
          + " pdfSha=" + pdfSha + " uriSha=" + uriSha;
      final File receipt = new File(getFilesDir(), "receipt-" + slot);
      final File tempReceipt = new File(getFilesDir(), "receipt-" + slot + ".part");
      check(!receipt.exists(), "unexpected existing receipt");
      try (FileOutputStream out = new FileOutputStream(tempReceipt)) {
        out.write((proof + "\n").getBytes(StandardCharsets.UTF_8));
        out.getFD().sync();
      }
      check(tempReceipt.renameTo(receipt), "atomic receipt");
      Log.i(TAG, proof);
    } finally { if (!file.delete() && file.exists()) Log.w(TAG, "temporary fixture cleanup failed"); }
  }
  private static String hex(byte[] bytes) {
    final StringBuilder out = new StringBuilder();
    for (byte value : bytes) out.append(String.format("%02x", value & 0xff));
    return out.toString();
  }
  private static char fixtureMark(Bitmap image) {
    int[] counts = new int[3];
    for (int y = 12; y < 84; y++) for (int x = 12; x < 84; x++) {
      int color = image.getPixel(x, y);
      int r = Color.red(color), g = Color.green(color), b = Color.blue(color);
      if (r > 105 && r - g > 45 && r - b > 45) counts[0]++;
      if (g > 105 && g - r > 45 && g - b > 45) counts[1]++;
      if (b > 105 && b - r > 45 && b - g > 45) counts[2]++;
    }
    int index = counts[0] >= counts[1] && counts[0] >= counts[2] ? 0 : counts[1] >= counts[2] ? 1 : 2;
    check(counts[index] >= 160, "known colored marker");
    return "ABC".charAt(index);
  }
}
