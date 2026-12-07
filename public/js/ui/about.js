import { closeDialog, createAboutPanel, openDialog } from './design-system.js';
import { getAppMetadata, invokeDesktop, isDesktop, openBrowser } from '../services/desktop.js';
import { toast } from './toast.js';

export function initAbout() {
    const dialog = document.getElementById('about-dialog');
    const content = document.getElementById('about-content');
    const triggers = [...document.querySelectorAll('[data-app-about]')];
    let panel, pending, disposed = false;
    const report = error => toast.error(`Could not open About: ${error?.message || error}`);

    async function open(trigger = document.activeElement) {
        try {
            if (!panel) {
                pending ||= getAppMetadata().then(metadata => {
                    if (disposed) return;
                    panel = createAboutPanel({
                        ...metadata,
                        logo: '/images/logo/logo.png',
                        description: 'A local RSS reader for news, digests and Watchdog alerts.',
                        author: 'Oliver Jessner',
                        license: 'MIT',
                        website: 'https://oliverjessner.at/NO-BULLSHIT-RSS',
                        sourceCode: 'https://github.com/oliverjessner/NO-BULLSHIT-RSS',
                        onOpenExternal: openBrowser,
                    });
                    panel.node.addEventListener('oj:openerror', () => toast.error('Could not open the link in your browser.'));
                    content.append(panel.node);
                    dialog.setAttribute('aria-labelledby', panel.node.querySelector('.oj-about-panel-title').id);
                }).finally(() => { pending = null; });
                await pending;
            }
            if (!disposed && !dialog.open) openDialog(dialog, { trigger });
        } catch (error) { report(error); }
    }

    const clicked = event => { void open(event.currentTarget); };
    async function consumeNativeRequest() {
        try { if (await invokeDesktop('about_take_request')) await open(); }
        catch (error) { report(error); }
    }
    triggers.forEach(button => button.addEventListener('click', clicked));
    if (isDesktop) {
        window.addEventListener('nbs:about', consumeNativeRequest);
        // A menu request can precede this webview's startup or recreate a closed main window.
        void consumeNativeRequest();
    }
    return () => {
        disposed = true;
        triggers.forEach(button => button.removeEventListener('click', clicked));
        window.removeEventListener('nbs:about', consumeNativeRequest);
        if (dialog.open) closeDialog(dialog);
        panel?.dispose(); panel?.node.remove();
    };
}
