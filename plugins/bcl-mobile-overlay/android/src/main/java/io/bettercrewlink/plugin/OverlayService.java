package io.bettercrewlink.plugin;

import android.app.Service;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.os.Binder;
import android.os.IBinder;
import android.provider.Settings;
import android.util.Log;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.widget.ImageView;
import android.widget.LinearLayout;

import java.util.ArrayList;
import java.util.List;

public class OverlayService extends Service {

    private WindowManager windowManager;
    private static final int ICON_SIZE_DP = 40;
    private static final int[] PLAYER_ICONS = {
        R.drawable.playericon_0, R.drawable.playericon_1, R.drawable.playericon_2,
        R.drawable.playericon_3, R.drawable.playericon_4, R.drawable.playericon_5,
        R.drawable.playericon_6, R.drawable.playericon_7, R.drawable.playericon_8,
        R.drawable.playericon_9, R.drawable.playericon_10, R.drawable.playericon_11,
        R.drawable.playericon_12, R.drawable.playericon_13, R.drawable.playericon_14,
        R.drawable.playericon_15, R.drawable.playericon_16, R.drawable.playericon_17
    };
    private LinearLayout iconsContainerView;
    private final List<ImageView> imageViews = new ArrayList<>();
    private ImageView audioImageView;
    private ImageView micImageView;
    private Runnable permissionLost;

    enum OVERLAY_BUTTON {
        MICROPHONE,
        AUDIO,
        REFRESH
    }

    final class OverlayBinder extends Binder {
        void render(OverlaySession session, Runnable onPermissionLost) {
            permissionLost = onPermissionLost;
            if (!Settings.canDrawOverlays(OverlayService.this)) {
                onPermissionLost.run();
                return;
            }
            if (iconsContainerView == null && !showWindow()) {
                onPermissionLost.run();
                return;
            }
            audioImageView.setImageResource(session.isAudioMuted() ? R.drawable.audio_off : R.drawable.audio_on);
            micImageView.setImageResource(session.isMicMuted() ? R.drawable.mic_off : R.drawable.mic_on);
            for (int color = 0; color < imageViews.size(); color++) {
                imageViews.get(color).setVisibility(session.isTalking(color) ? View.VISIBLE : View.GONE);
            }
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return new OverlayBinder();
    }

    private ImageView addImage(int resource) {
        ImageView icon = new ImageView(this);
        icon.setImageResource(resource);
        int pixels = Math.round(ICON_SIZE_DP * getResources().getDisplayMetrics().density);
        iconsContainerView.addView(icon, new LinearLayout.LayoutParams(pixels, pixels));
        return icon;
    }

    private ImageView addButton(int image, int description, OVERLAY_BUTTON button) {
        ImageView icon = addImage(image);
        icon.setContentDescription(getString(description));
        icon.setOnClickListener(view -> {
            if (BetterCrewlinkNativeServicePlugin.bridgeP != null) {
                BetterCrewlinkNativeServicePlugin.bridgeP.triggerWindowJSEvent("press_overlay", "{ 'action': '" + button + "' }");
            }
        });
        return icon;
    }

    private boolean showWindow() {
        windowManager = getSystemService(WindowManager.class);
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                PixelFormat.TRANSPARENT);
        params.gravity = Gravity.TOP | Gravity.START;
        params.x = 0;
        params.y = 100;

        iconsContainerView = createRow(params);
        addButton(R.drawable.refresh_button, R.string.bcl_refresh, OVERLAY_BUTTON.REFRESH);
        micImageView = addButton(R.drawable.mic_on, R.string.bcl_microphone, OVERLAY_BUTTON.MICROPHONE);
        audioImageView = addButton(R.drawable.audio_on, R.string.bcl_audio, OVERLAY_BUTTON.AUDIO);
        for (int resource : PLAYER_ICONS) {
            ImageView icon = addImage(resource);
            icon.setVisibility(View.GONE);
            imageViews.add(icon);
        }
        try {
            windowManager.addView(iconsContainerView, params);
            return true;
        } catch (WindowManager.BadTokenException | SecurityException error) {
            Log.w("OverlayService", "Unable to attach overlay", error);
            clearViews();
            return false;
        }
    }

    private void updateWindow(WindowManager.LayoutParams params) {
        if (iconsContainerView == null) return;
        try {
            windowManager.updateViewLayout(iconsContainerView, params);
        } catch (WindowManager.BadTokenException | IllegalArgumentException | SecurityException error) {
            Log.w("OverlayService", "Overlay window unavailable", error);
            if (permissionLost != null) permissionLost.run();
        }
    }

    private LinearLayout createRow(WindowManager.LayoutParams params) {
        int touchSlop = ViewConfiguration.get(this).getScaledTouchSlop();
        return new LinearLayout(this) {
            private int startX;
            private int startY;
            private float downX;
            private float downY;
            private boolean dragging;

            private final GestureDetector gestures = new GestureDetector(OverlayService.this,
                    new GestureDetector.SimpleOnGestureListener() {
                        @Override
                        public boolean onDoubleTap(MotionEvent event) {
                            if (iconsContainerView == null) return false;
                            boolean horizontal = iconsContainerView.getOrientation() == LinearLayout.HORIZONTAL;
                            iconsContainerView.setOrientation(horizontal ? LinearLayout.VERTICAL : LinearLayout.HORIZONTAL);
                            params.x = 0;
                            params.y = 0;
                            updateWindow(params);
                            return true;
                        }
                    });

            @Override
            public boolean dispatchTouchEvent(MotionEvent event) {
                if (iconsContainerView == null) return false;
                boolean handled = gestures.onTouchEvent(event);
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        startX = params.x;
                        startY = params.y;
                        downX = event.getRawX();
                        downY = event.getRawY();
                        dragging = handled;
                        break;
                    case MotionEvent.ACTION_MOVE:
                        int dx = Math.round(event.getRawX() - downX);
                        int dy = Math.round(event.getRawY() - downY);
                        if (!dragging && Math.abs(dx) + Math.abs(dy) <= touchSlop) break;
                        if (!dragging) {
                            MotionEvent cancel = MotionEvent.obtain(event);
                            cancel.setAction(MotionEvent.ACTION_CANCEL);
                            super.dispatchTouchEvent(cancel);
                            cancel.recycle();
                            dragging = true;
                        }
                        boolean rtl = iconsContainerView.getLayoutDirection() == View.LAYOUT_DIRECTION_RTL;
                        params.x = startX + (rtl ? -dx : dx);
                        params.y = startY + dy;
                        updateWindow(params);
                        break;
                }
                if (!dragging) super.dispatchTouchEvent(event);
                return true;
            }
        };
    }

    private void clearViews() {
        iconsContainerView = null;
        imageViews.clear();
        audioImageView = null;
        micImageView = null;
        windowManager = null;
    }

    private void removeWindow() {
        permissionLost = null;
        if (iconsContainerView == null) return;
        try {
            windowManager.removeView(iconsContainerView);
        } catch (IllegalArgumentException | SecurityException error) {
            Log.w("OverlayService", "Unable to remove overlay", error);
        } finally {
            clearViews();
        }
    }

    @Override
    public boolean onUnbind(Intent intent) {
        removeWindow();
        return false;
    }

    @Override
    public void onDestroy() {
        removeWindow();
        super.onDestroy();
    }
}
