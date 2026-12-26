package io.bettercrewlink.plugin;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;

/** Delivers notification actions to the active voice session. */
public final class NotificationActionReceiver extends BroadcastReceiver {
    static final String REFRESH = "REFRESH";
    static final String MUTE_AUDIO = "MUTEAUDIO";
    static final String MUTE_MICROPHONE = "MUTEMICROPHONE";

    @Override
    public void onReceive(Context context, Intent intent) {
        Bridge bridge = BetterCrewlinkNativeServicePlugin.bridgeP;
        if (bridge == null || intent == null) return;
        String action = intent.getAction();
        if (!REFRESH.equals(action) && !MUTE_AUDIO.equals(action) && !MUTE_MICROPHONE.equals(action)) return;
        JSObject payload = new JSObject();
        payload.put("action", action);
        bridge.triggerWindowJSEvent("bettercrewlink_notification", payload.toString());
    }
}
