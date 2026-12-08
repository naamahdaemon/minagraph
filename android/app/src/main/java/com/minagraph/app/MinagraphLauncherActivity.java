package com.minagraph.app;

import android.view.WindowManager;

import androidx.browser.trusted.TrustedWebActivityDisplayMode;

import com.google.androidbrowserhelper.trusted.LauncherActivity;

/** Launches the verified web origin in sticky immersive mode, including the short-edge cutout. */
public class MinagraphLauncherActivity extends LauncherActivity {
    @Override
    protected TrustedWebActivityDisplayMode getDisplayMode() {
        return new TrustedWebActivityDisplayMode.ImmersiveMode(
                true,
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        );
    }
}
