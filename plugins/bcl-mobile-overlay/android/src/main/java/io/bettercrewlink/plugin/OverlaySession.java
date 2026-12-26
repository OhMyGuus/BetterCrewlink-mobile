package io.bettercrewlink.plugin;

import java.util.function.Consumer;

/** Buffers the current overlay state until the local service is bound. */
final class OverlaySession {
    static final int COLOR_COUNT = 18;
    private final boolean[] talking = new boolean[COLOR_COUNT];
    private boolean closed;
    private Consumer<OverlaySession> renderer;
    private boolean micMuted;
    private boolean audioMuted;

    void attach(Consumer<OverlaySession> renderer) {
        if (closed) return;
        this.renderer = renderer;
        render();
    }

    void setMuted(boolean mic, boolean audio) {
        if (closed || (micMuted == mic && audioMuted == audio)) return;
        micMuted = mic;
        audioMuted = audio;
        render();
    }

    void setTalking(int color, boolean active) {
        if (closed || color < 0 || color >= talking.length || talking[color] == active) return;
        talking[color] = active;
        render();
    }

    boolean isTalking(int color) {
        return talking[color];
    }

    boolean isMicMuted() {
        return micMuted;
    }

    boolean isAudioMuted() {
        return audioMuted;
    }

    void close() {
        closed = true;
        renderer = null;
    }

    private void render() {
        if (renderer != null) renderer.accept(this);
    }
}
