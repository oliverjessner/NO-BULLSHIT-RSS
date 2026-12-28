import { t } from '../i18n.js';
import { invokeDesktop, isDesktop } from './desktop.js';
import { toast } from '../ui/toast.js';

const sections = new Set(['main', 'digest', 'stories', 'rankings', 'watchdog', 'analytics', 'settings']);

export function initDockNavigation(navigate) {
    if (!isDesktop) return () => {};
    let disposed = false,
        running = false,
        pending = false;
    const report = error => {
        if (!disposed) toast.error(t('Could not open Dock section: {{error}}', { error: error.message }));
    };
    async function consume() {
        pending = true;
        if (running) return;
        running = true;
        try {
            while (pending && !disposed) {
                pending = false;
                try {
                    const destination = await invokeDesktop('dock_take_request');
                    // Loading one section must not delay a later menu selection.
                    if (!disposed && sections.has(destination))
                        void Promise.resolve(navigate(destination)).catch(report);
                } catch (error) {
                    report(error);
                }
            }
        } finally {
            running = false;
        }
    }
    window.addEventListener('nbs:dock-navigation', consume);
    // Called after frontend initialization; requests made during startup remain native.
    void consume();
    return () => {
        disposed = true;
        window.removeEventListener('nbs:dock-navigation', consume);
    };
}
