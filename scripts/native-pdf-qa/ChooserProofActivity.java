package com.ahmedelmadni.waraqah.pdfunderqa;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import com.getcapacitor.BridgeActivity;

/** Isolated emulator QA only. Observe the real Intent without modifying dispatch or result. */
public final class MainActivity extends BridgeActivity {
  private final java.util.Set<Integer> chooserRequests = new java.util.HashSet<>();
  @SuppressWarnings("deprecation")
  @Override
  public void startActivityForResult(Intent outer, int requestCode, Bundle options) {
    if (outer != null && Intent.ACTION_CHOOSER.equals(outer.getAction())) {
      chooserRequests.add(requestCode);
      Intent target = outer.getParcelableExtra(Intent.EXTRA_INTENT);
      Uri stream = target == null ? null : target.getParcelableExtra(Intent.EXTRA_STREAM);
      Log.i("WARAQAH_QA_CHOOSER", "QA_SHARESHEET " + SystemClock.elapsedRealtime()
          + " send=" + (target != null && Intent.ACTION_SEND.equals(target.getAction()))
          + " pdf=" + (target != null && "application/pdf".equals(target.getType()))
          + " stream=" + (stream != null && "content".equals(stream.getScheme())
              && (getPackageName() + ".fileprovider").equals(stream.getAuthority()))
          + " grant=" + (target != null && (target.getFlags() & Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0)
          + " request=" + requestCode);
    }
    super.startActivityForResult(outer, requestCode, options);
  }
  @Override
  protected void onActivityResult(int requestCode, int resultCode, Intent data) {
    if (chooserRequests.remove(requestCode)) {
      Log.i("WARAQAH_QA_CHOOSER", "QA_SHARE_RESULT " + SystemClock.elapsedRealtime()
          + " request=" + requestCode + " canceled=" + (resultCode == Activity.RESULT_CANCELED));
    }
    super.onActivityResult(requestCode, resultCode, data);
  }
}
