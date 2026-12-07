import { createAboutModal } from './design-system.js';
import { getAppMetadata, invokeDesktop, isDesktop, openBrowser } from '../services/desktop.js';
import { toast } from './toast.js';

export function initAbout() {
    const triggers = [...document.querySelectorAll('[data-app-about]')];
    let modal, pending, disposed = false;
    const report = error => toast.error(`Could not open About: ${error?.message || error}`);

    async function open(trigger = document.activeElement) {
        try {
            if (!modal) {
                pending ||= getAppMetadata().then(metadata => {
                    if (disposed) return;
                    modal = createAboutModal({
                        ...metadata,
                        logo: '/images/logo/logo.png',
                        description: 'A local RSS reader for news, digests and Watchdog alerts.',
                        author: 'Oliver Jessner',
                        license: 'MIT',
                        website: 'https://oliverjessner.at/NO-BULLSHIT-RSS',
                        sourceCode: 'https://github.com/oliverjessner/NO-BULLSHIT-RSS',
                        accent: getComputedStyle(document.documentElement).getPropertyValue('--oj-accent').trim(),
                        onOpenExternal: openBrowser,
                    });
                    modal.node.addEventListener('oj:openerror', () => toast.error('Could not open the link in your browser.'));
                    document.body.append(modal.node);
                }).finally(() => { pending = null; });
                await pending;
            }
            if (!disposed) modal.open(trigger);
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
        modal?.dispose(); modal?.node.remove();
    };
}
