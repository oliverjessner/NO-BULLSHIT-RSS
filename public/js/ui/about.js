import { language, t } from '../i18n.js';
import { createAboutModal } from './design-system.js';
import { getAppMetadata, invokeDesktop, isDesktop, openBrowser } from '../services/desktop.js';
import { toast } from './toast.js';

export function initAbout(identity) {
    let modalLanguage;
    let modal,
        pending,
        disposed = false;
    const report = error => toast.error(t('Could not open About: {{error}}', { error: error?.message || error }));

    async function open(trigger = document.activeElement) {
        try {
            if (modal && modalLanguage !== language()) {
                modal.dispose();
                modal.node.remove();
                modal = null;
            }
            if (!modal) {
                pending ||= (identity.version ? Promise.resolve(identity) : getAppMetadata())
                    .then(metadata => {
                        if (disposed) return;
                        modalLanguage = language();
                        modal = createAboutModal({
                            ...metadata,
                            logo: identity.logo,
                            language: modalLanguage,
                            description: t('A local RSS reader for news, digests and Watchdog alerts.'),
                            author: 'Oliver Jessner',
                            license: 'MIT',
                            website: 'https://oliverjessner.at/NO-BULLSHIT-RSS',
                            sourceCode: 'https://github.com/oliverjessner/NO-BULLSHIT-RSS',
                            accent: getComputedStyle(document.documentElement).getPropertyValue('--oj-accent').trim(),
                            onOpenExternal: openBrowser,
                        });
                        modal.node.addEventListener('oj:openerror', () =>
                            toast.error(t('Could not open the link in your browser.'))
                        );
                        document.body.append(modal.node);
                    })
                    .finally(() => {
                        pending = null;
                    });
                await pending;
            }
            if (!disposed) modal.open(trigger);
        } catch (error) {
            report(error);
        }
    }

    async function consumeNativeRequest() {
        try {
            if (await invokeDesktop('about_take_request')) await open();
        } catch (error) {
            report(error);
        }
    }
    if (isDesktop) {
        window.addEventListener('nbs:about', consumeNativeRequest);
        // A menu request can precede this webview's startup or recreate a closed main window.
        void consumeNativeRequest();
    }
    function dispose() {
        disposed = true;
        window.removeEventListener('nbs:about', consumeNativeRequest);
        modal?.dispose();
        modal?.node.remove();
    }
    return { open, dispose };
}
