import { subscribe } from './events.js';
import { watchdogSummary } from './watchdogs.js';

export function sendDesktopNotification(notification, { desktop = process.env.DESKTOP_PARENT_WATCHDOG === '1', output = process.stdout } = {}) {
    if (!desktop) return;
    return writeDesktopEvent({ type: 'watchdog.notification', ...notification }, output);
}

// The backend continues receiving matches while the reader window is closed.
// Always send the absolute unread total, independent of notification settings.
export function startWatchdogBadge(output = process.stdout) {
    async function refresh() {
        try {
            const { unreadCount } = await watchdogSummary();
            await writeDesktopEvent({ type: 'watchdog.badge', count: unreadCount }, output);
        } catch (error) {
            console.error('Could not update Watchdog Dock badge:', error.message);
        }
    }
    const unsubscribe = subscribe(({ event }) => {
        if (event === 'watchdogs.updated') void refresh();
    });
    void refresh();
    return unsubscribe;
}

function writeDesktopEvent(event, output) {
    return new Promise((resolve, reject) => {
        const onError = error => reject(error);
        output.once?.('error', onError);
        try {
            output.write(`NBS_DESKTOP_EVENT ${JSON.stringify(event)}\n`, error => {
                if (error) reject(error); // Keep the listener until the stream emits its error.
                else { output.off?.('error', onError); resolve(); }
            });
        } catch (error) { output.off?.('error', onError); reject(error); }
    });
}
