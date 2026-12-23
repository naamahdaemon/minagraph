package com.minagraph.app;

import android.Manifest;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;

public class PushRegistrationActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Uri uri = getIntent().getData();
        if (uri == null || !"minagraph".equals(uri.getScheme())
                || !"push-registration".equals(uri.getHost())
                || !MinagraphMessagingService.canRegister(this)
                || MinagraphMessagingService.preferences(this).contains("user_id")
                || !MinagraphMessagingService.installationId(this).equals(uri.getQueryParameter("installationId"))) {
            finish();
            return;
        }
        String userId = uri.getQueryParameter("userId");
        if (userId == null || !userId.matches("[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")) {
            finish();
            return;
        }
        MinagraphMessagingService.preferences(this).edit().putString("user_id", userId).apply();
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        } else {
            registerAndClose();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == 1 && (results.length == 0 || results[0] != PackageManager.PERMISSION_GRANTED)) {
            MinagraphMessagingService.preferences(this).edit().remove("user_id").apply();
        }
        registerAndClose();
    }

    private void registerAndClose() {
        MinagraphMessagingService.refreshRegistration(this);
        finish();
    }
}
