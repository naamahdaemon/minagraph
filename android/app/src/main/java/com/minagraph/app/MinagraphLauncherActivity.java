package com.minagraph.app;

import android.net.Uri;
import android.os.Bundle;
import android.view.WindowManager;

import androidx.browser.trusted.TrustedWebActivityDisplayMode;

import com.google.androidbrowserhelper.trusted.LauncherActivity;

/** Launches the verified web origin in sticky immersive mode, including the short-edge cutout. */
public class MinagraphLauncherActivity extends LauncherActivity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        MinagraphMessagingService.refreshRegistration(this);
    }

    @Override
    protected Uri getLaunchingUrl() {
        Uri url = super.getLaunchingUrl();
        if (!MinagraphMessagingService.canRegister(this)
                || !"https".equals(url.getScheme())
                || !"webapp.minagraph.com".equals(url.getHost())
                || url.getPort() != -1
                || url.getFragment() != null) return url;
        if (MinagraphMessagingService.preferences(this).contains("user_id")) return url;
        return url.buildUpon().fragment("android-push=" + MinagraphMessagingService.installationId(this)).build();
    }

    @Override
    protected TrustedWebActivityDisplayMode getDisplayMode() {
        return new TrustedWebActivityDisplayMode.ImmersiveMode(
                true,
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        );
    }
}
