package io.bettercrewlink.plugin;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.Bridge;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.ServiceConnection;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.provider.Settings;
import android.net.Uri;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

@CapacitorPlugin(name = "BetterCrewlinkNativeService")
public class BetterCrewlinkNativeServicePlugin extends Plugin {

    static Bridge bridgeP;
    private boolean audioMuted = false;
    private boolean micMuted = false;
    private static final long REFRESH_INTERVAL_MS = 5000;
    private static final int NOTIFICATION_ID = -574543954;
    private final Handler main = new Handler(Looper.getMainLooper());
    private OverlayConnection overlay;
    private boolean permissionPrompted;

    private final Runnable refresh = new Runnable() {
        @Override
        public void run() {
            if (overlay != null && !Settings.canDrawOverlays(getContext())) {
                permissionMissing();
            }
            createNotification();
            main.postDelayed(this, REFRESH_INTERVAL_MS);
        }
    };

    private final class OverlayConnection implements ServiceConnection {
        final OverlaySession session = new OverlaySession();

        @Override
        public void onServiceConnected(ComponentName name, IBinder binder) {
            if (overlay != this) return;
            OverlayService.OverlayBinder ui = (OverlayService.OverlayBinder) binder;
            session.attach(state -> ui.render(state, () -> {
                if (overlay == this) permissionMissing();
            }));
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            if (overlay == this) stopOverlay();
        }

        @Override
        public void onBindingDied(ComponentName name) {
            onServiceDisconnected(name);
        }
    }

    private void stopOverlay() {
        if (overlay == null) return;
        OverlayConnection current = overlay;
        overlay = null;
        current.session.close();
        getContext().unbindService(current);
    }

    private void permissionMissing() {
        stopOverlay();
        bridge.triggerWindowJSEvent("overlay_permission_missing", "{}");
    }

    private void updateOverlay(boolean enabled) {
        if (!enabled) {
            permissionPrompted = false;
            stopOverlay();
            return;
        }
        Context context = getContext();
        if (!Settings.canDrawOverlays(context)) {
            permissionMissing();
            if (!permissionPrompted) {
                permissionPrompted = true;
                Intent intent = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:" + context.getPackageName()));
                try {
                    getActivity().startActivity(intent);
                } catch (ActivityNotFoundException | SecurityException error) {
                    Log.w("OverlayPlugin", "Overlay settings unavailable", error);
                }
            }
            return;
        }
        permissionPrompted = false;
        if (overlay == null) {
            OverlayConnection connection = new OverlayConnection();
            try {
                if (!context.bindService(new Intent(context, OverlayService.class), connection, Context.BIND_AUTO_CREATE)) {
                    context.unbindService(connection);
                    bridge.triggerWindowJSEvent("overlay_permission_missing", "{}");
                    return;
                }
            } catch (SecurityException error) {
                Log.w("OverlayPlugin", "Unable to bind overlay", error);
                permissionMissing();
                return;
            }
            overlay = connection;
        }
        overlay.session.setMuted(micMuted, audioMuted);
    }

    @PluginMethod()
    public void showNotification(PluginCall call) {
        main.post(() -> {
            audioMuted = call.getBoolean("audiomuted", false);
            micMuted = call.getBoolean("micmuted", false);
            createNotification();
            main.removeCallbacks(refresh);
            main.postDelayed(refresh, REFRESH_INTERVAL_MS);
            updateOverlay(call.getBoolean("overlayEnabled", false));
            resolve(call);
        });
    }

    @PluginMethod()
    public void showTalking(PluginCall call) {
        main.post(() -> {
            if (overlay != null) {
                overlay.session.setTalking(call.getInt("color", -1), call.getBoolean("talking", false));
            }
            resolve(call);
        });
    }

    private void resolve(PluginCall call) {
        JSObject result = new JSObject();
        result.put("result", "ok");
        result.put("value", "ok");
        call.resolve(result);
    }

    private void stop() {
        main.removeCallbacks(refresh);
        permissionPrompted = false;
        stopOverlay();
        if (bridgeP == bridge) bridgeP = null;
        NotificationManagerCompat.from(getContext()).cancel(NOTIFICATION_ID);
    }

    @PluginMethod()
    public void disconnect(PluginCall call) {
        main.post(() -> {
            stop();
            resolve(call);
        });
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (permissionPrompted && Settings.canDrawOverlays(getContext())) {
            updateOverlay(true);
        } else if (overlay != null && !Settings.canDrawOverlays(getContext())) {
            permissionMissing();
        }
    }

    @Override
    protected void handleOnDestroy() {
        main.removeCallbacksAndMessages(null);
        stop();
        super.handleOnDestroy();
    }

    private PendingIntent createAction(String action) {
        Intent intent = new Intent(this.getContext(), NotificationActionReceiver.class);
        intent.setAction(action);
        return PendingIntent.getBroadcast(
                this.getContext(),
                0,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private void createNotification() {
        bridgeP = bridge;
        Context context = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        PendingIntent refreshAction = createAction(NotificationActionReceiver.REFRESH);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this.getContext(),
                "bettercrewlink-background-id")
                .setSmallIcon(R.drawable.ic_notification)
                .setContentIntent(refreshAction)
                .setContentTitle("BetterCrewlink")
                .setContentText("Click to refresh or expand for more")
                .addAction(0, "refresh", refreshAction)
                .addAction(0, this.micMuted ? "unmute" : "mute",
                        createAction(NotificationActionReceiver.MUTE_MICROPHONE))
                .addAction(0, this.audioMuted ? "undeafen" : "deafen",
                        createAction(NotificationActionReceiver.MUTE_AUDIO))
                .setAutoCancel(false)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT);

        try {
            NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, builder.build());
        } catch (SecurityException error) {
            Log.w("OverlayPlugin", "Notification permission unavailable", error);
        }
    }

}
