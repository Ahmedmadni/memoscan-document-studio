package com.ahmedelmadni.waraqah.textqa;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.widget.TextView;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/** CI-only independent, permission-free, no-network synthetic text recipient. */
public final class TextReceiver extends Activity {
  @Override public void onCreate(Bundle state) {
    super.onCreate(state);
    TextView message = new TextView(this);
    message.setTextIsSelectable(true);
    setContentView(message);
    try {
      Intent incoming = getIntent();
      if (!Intent.ACTION_SEND.equals(incoming.getAction()) || !"text/plain".equals(incoming.getType()))
        throw new IllegalArgumentException("unexpected MIME or action");
      Uri uri = incoming.getParcelableExtra(Intent.EXTRA_STREAM);
      if (uri == null || !"content".equals(uri.getScheme()))
        throw new IllegalArgumentException("missing content URI");
      byte[] expected = ("إجمالي الفاتورة INV-722 مبلغ ٢٤٫٧٥ ريال\n"
        + "إجمالي AG-583 مبلغ ١٬٢٣٤٫٥٠ ريال\n"
        + "Ref Z-100 Amount ١٢٣٬٤٥٦٫٧٨").getBytes(StandardCharsets.UTF_8);
      ByteArrayOutputStream output = new ByteArrayOutputStream();
      try (InputStream input = getContentResolver().openInputStream(uri)) {
        byte[] chunk = new byte[512];
        int n;
        while ((n = input.read(chunk)) != -1) {
          output.write(chunk, 0, n);
          if (output.size() > 4096) throw new IllegalArgumentException("unexpected file length");
        }
      }
      if (!Arrays.equals(expected, output.toByteArray())) throw new IllegalArgumentException("bytes differ");
      message.setText(new String(output.toByteArray(), StandardCharsets.UTF_8));
      Log.i("WaraqahTextQA", "PASS exact UTF-8 via independent ContentResolver");
    } catch(Exception e) {
      message.setText("FAIL");
      Log.e("WaraqahTextQA", "FAIL " + e.getClass().getSimpleName());
    }
  }
}
