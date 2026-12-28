import { t } from '../i18n.js';
import { closeDialog, openDialog, initOJ, confirmDialog } from '../ui/design-system.js';
import { initSelectDropdowns } from '../ui/select-dropdown.js';
import { toast } from '../ui/toast.js';

export function node(tag, cls = '', content) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (content != null) n.textContent = content;
    return n;
}
export function line(...children) {
    const row = node('div', 'story-line');
    row.append(...children.filter(Boolean));
    return row;
}
export const report = err => {
    if (err.name !== 'AbortError') toast.error(t(err.message));
};
export function button(label, fn, cls = 'oj-button oj-button-ghost oj-button-compact', icon) {
    const b = node(
        'button',
        cls,
        t(
            ['note', 'event', 'quote', 'accept', 'dismiss'].includes(label)
                ? label[0].toUpperCase() + label.slice(1)
                : label
        )
    );
    b.type = 'button';
    if (icon) {
        const i = node('i', 'fa-solid fa-' + icon);
        i.setAttribute('aria-hidden', 'true');
        b.prepend(i);
    }
    if (fn)
        b.addEventListener('click', async event => {
            if (b.ariaBusy === 'true') return;
            b.ariaBusy = 'true';
            try {
                await fn(event);
            } catch (err) {
                report(err);
            } finally {
                b.removeAttribute('aria-busy');
            }
        });
    return b;
}
export function more(fn) {
    const b = button('', fn, 'oj-icon-button', 'ellipsis');
    b.title = t('More actions');
    b.setAttribute('aria-label', b.title);
    b.setAttribute('aria-haspopup', 'dialog');
    return b;
}
export const primary = 'oj-button oj-button-primary';
export const secondary = 'oj-button oj-button-secondary oj-button-compact';
export function select(id, options, current, label, change) {
    const input = node('select');
    input.id = 'story-' + id;
    input.dataset.ojSelectDropdown = '';
    input.setAttribute('aria-label', t(label));
    for (const [key, name] of options) input.append(new Option(name, key));
    input.value = String(current);
    if (change) input.addEventListener('change', () => change(input.value));
    return input;
}
export function span(first, last) {
    if (!first || !last) return '—';
    const min = Math.floor((Date.parse(last) - Date.parse(first)) / 60000);
    return [
        min >= 1440 ? Math.floor(min / 1440) + t('d') : '',
        min >= 60 ? (Math.floor(min / 60) % 24) + 'h' : '',
        (min % 60) + 'm',
    ]
        .filter(Boolean)
        .join(' ');
}
export function confirm(label, message) {
    return confirmDialog({
        title: t(label),
        message,
        confirmLabel: t(label),
        cancelLabel: t('Cancel'),
        variant: 'danger',
    });
}

export function dialog(title, build, submitLabel, onSave) {
    const root = node('dialog', 'oj-dialog modal story-dialog');
    root.setAttribute('aria-label', t(title));
    const form = node('form', 'story-form');
    const header = node('div', 'oj-dialog-header modal-header');
    const body = node('div', 'oj-dialog-body modal-body story-fields');
    const footer = node('div', 'oj-dialog-footer modal-actions');
    const close = () => closeDialog(root);
    const cancel = button('Cancel', close);
    header.append(node('h2', 'oj-dialog-title', t(title)));
    form.append(header, body, footer);
    root.append(form);
    const cleanups = [];
    build(body, close, cleanups);
    footer.append(cancel);
    if (onSave) {
        const submit = button(submitLabel, null, primary);
        submit.type = 'submit';
        footer.append(submit);
        form.onsubmit = async event => {
            event.preventDefault();
            if (submit.disabled) return;
            submit.disabled = true;
            try {
                if ((await onSave()) !== false) close();
            } catch (err) {
                report(err);
            } finally {
                submit.disabled = false;
            }
        };
    } else form.onsubmit = e => e.preventDefault();
    document.body.append(root);
    cleanups.push(initSelectDropdowns(root), initOJ(root));
    root.addEventListener(
        'close',
        () => {
            for (const cleanup of cleanups.reverse()) cleanup?.();
            root.remove();
        },
        { once: true }
    );
    openDialog(root, { trigger: document.activeElement });
    return root;
}

export function choices(title, items) {
    return dialog(title, (body, close) => {
        for (const [label, action, icon] of items.filter(Boolean))
            body.append(
                button(
                    label,
                    async () => {
                        close();
                        await action();
                    },
                    'oj-button oj-button-ghost',
                    icon
                )
            );
    });
}
export function field(body, label, key, value = '', type = 'text', required = false) {
    const input = node(type === 'textarea' ? 'textarea' : 'input', type === 'textarea' ? 'oj-textarea' : 'oj-input');
    if (type !== 'textarea') input.type = type;
    input.id = 'story-' + key;
    input.name = key;
    input.required = required;
    input.value = value;
    const caption = node('label', 'oj-label', t(label));
    caption.htmlFor = input.id;
    body.append(caption, input);
    return input;
}
