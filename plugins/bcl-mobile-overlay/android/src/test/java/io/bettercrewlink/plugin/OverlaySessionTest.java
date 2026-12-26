package io.bettercrewlink.plugin;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Test;
import java.util.concurrent.atomic.AtomicInteger;

public class OverlaySessionTest {
    @Test
    public void bindingRendersTheLatestPendingState() {
        OverlaySession session = new OverlaySession();
        session.setMuted(true, false);
        session.setTalking(17, true);
        AtomicInteger renders = new AtomicInteger();
        session.attach(state -> {
            assertTrue(state.isMicMuted());
            assertFalse(state.isAudioMuted());
            assertTrue(state.isTalking(17));
            renders.incrementAndGet();
        });
        session.setTalking(-1, true);
        session.setTalking(18, true);
        session.setTalking(17, true);
        session.setMuted(true, false);
        assertEquals(1, renders.get());
    }

    @Test
    public void stopBeforeBindingIgnoresDelayedCallbacks() {
        OverlaySession session = new OverlaySession();
        session.close();
        session.close();
        session.attach(state -> fail("Closed session rendered"));
        session.setTalking(0, true);
        session.setMuted(true, true);
        assertFalse(session.isTalking(0));
        assertFalse(session.isMicMuted());
    }

    @Test
    public void permissionLossDuringRenderDoesNotCarryStateIntoANewSession() {
        OverlaySession first = new OverlaySession();
        first.setTalking(0, true);
        AtomicInteger renders = new AtomicInteger();
        first.attach(state -> {
            renders.incrementAndGet();
            state.close();
        });
        first.setTalking(1, true);
        assertEquals(1, renders.get());
        OverlaySession next = new OverlaySession();
        next.attach(state -> renders.incrementAndGet());
        assertFalse(next.isTalking(0));
        next.setTalking(1, true);
        assertTrue(next.isTalking(1));
        assertEquals(3, renders.get());
    }
}
