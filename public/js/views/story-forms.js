import { t } from '../i18n.js';
import { api } from '../api/client.js';
import { store } from '../state/store.js';
import { createMultiselect } from '../ui/design-system.js';
import { toast } from '../ui/toast.js';
import { downloadExport } from '../utils/export.js';
import { dialog, button, field, node, select, choices, report, confirm } from '../components/story-ui.js';

function multi(label, options, values = [], cleanups) {
    const value = values.map(String);
    for (const key of value) if (!options.some(o => o.value === key)) options.push({ value: key, label: key });
    const control = createMultiselect({
        label: t(label),
        options,
        value,
        labels: {
            placeholder: t('Select options'),
            search: t('Search options'),
            searchPlaceholder: t('Find an option'),
            reset: t('Reset selection'),
            empty: t('No options available.'),
            noResults: t('No options found.'),
        },
        formatSelection: items =>
            items.length > 1
                ? t('{{total}} selected', { total: items.length })
                : items[0]?.label || t('Select options'),
    });
    cleanups.push(() => control.dispose());
    return control;
}

export function editStory(s, done) {
    let title, description, keywords, mode, topics, feeds;
    dialog(
        s.id ? 'Edit story' : 'New Story',
        (body, close, cleanup) => {
            title = field(body, 'Title', 'title', s.title, 'text', true);
            title.maxLength = 1000;
            description = field(body, 'Description', 'description', s.description, 'textarea');
            description.maxLength = 10000;
            keywords = field(body, 'Keywords (comma separated)', 'keywords', s.keywords?.join(', '));
            mode = select(
                'mode',
                ['manual', 'suggested', 'automatic'].map(m => [m, t(m[0].toUpperCase() + m.slice(1))]),
                s.mode || 'suggested',
                'Matching mode'
            );
            const label = node('label', 'oj-label', t('Matching mode'));
            label.htmlFor = mode.id;
            topics = multi(
                'Topics',
                store.reference.topics.map(o => ({ value: o.slug, label: o.label || o.slug })),
                s.topics,
                cleanup
            );
            feeds = multi(
                'RSS feeds',
                store.reference.feeds.map(o => ({ value: String(o.id), label: o.name || o.feedUrl })),
                s.feedIds,
                cleanup
            );
            body.append(
                label,
                mode,
                node('p', 'oj-helper', t('Automatic adds strong matches. Other matches need review.')),
                topics.node,
                feeds.node,
                node('p', 'oj-helper', t('Leave feeds empty to include all sources.'))
            );
        },
        s.id ? 'Save' : 'Create new story',
        async () => {
            const result = await api.storyWrite(s.id ? '/' + s.id + '/update' : '', {
                title: title.value.trim(),
                description: description.value,
                keywords: keywords.value
                    .split(',')
                    .map(x => x.trim())
                    .filter(Boolean),
                mode: mode.value,
                topics: topics.value(),
                feedIds: feeds.value().map(Number),
                articleIds: s.articleIds,
            });
            await done(result);
        }
    );
}

function localTime(value) {
    const d = new Date(value || Date.now());
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}
export function editEntry(entry, write) {
    const { kind } = entry;
    let title, text, at, url;
    dialog(
        entry.id ? 'Edit entry' : kind,
        body => {
            title = field(
                body,
                kind === 'quote' ? 'Person or organisation' : 'Title',
                'entry-title',
                entry.title,
                'text',
                true
            );
            text = field(body, kind === 'quote' ? 'Quote' : 'Text', 'text', entry.text, 'textarea', true);
            at = field(body, 'Date and time', 'at', localTime(entry.at), 'datetime-local', true);
            at.step = 1;
            if (kind !== 'note') url = field(body, 'Source URL', 'url', entry.url || '', 'url');
        },
        'Save',
        async () => {
            const date = new Date(at.value);
            if (localTime(date).slice(0, 16) !== at.value.slice(0, 16)) throw Error(t('Invalid local time'));
            await write('entry', {
                entryId: entry.id,
                kind,
                title: title.value,
                text: text.value,
                url: url?.value || '',
                at: date.toISOString(),
            });
        }
    );
}

function picker({ heading, endpoint, exclude, save, label, extra, preview, multiple = false }) {
    const selected = new Set();
    let controller,
        previewId,
        timeout,
        version = 0;
    dialog(
        heading,
        (body, close, cleanups) => {
            if (extra)
                body.append(
                    button(
                        'Create new story',
                        () => {
                            close();
                            extra();
                        },
                        'oj-button oj-button-secondary',
                        'plus'
                    )
                );
            const input = field(body, 'Search', 'lookup', '', 'search');
            const list = node('div', 'story-options oj-scroll-area');
            const detail = node('p', 'oj-helper');
            detail.role = 'status';
            const load = async (offset = 0) => {
                controller?.abort();
                controller = new AbortController();
                const { signal } = controller;
                try {
                    const result = await api.stories(endpoint, { q: input.value, offset }, signal);
                    if (signal.aborted) return;
                    if (!offset) list.replaceChildren();
                    list.querySelector('button')?.remove();
                    for (const item of result.items) {
                        if (item.id === exclude) continue;
                        const row = node('label', 'story-option');
                        const control = node('input', 'oj-checkbox');
                        control.type = multiple ? 'checkbox' : 'radio';
                        control.name = 'selection';
                        control.checked = selected.has(item.id);
                        control.onchange = async () => {
                            if (!multiple) selected.clear();
                            if (control.checked) selected.add(item.id);
                            else selected.delete(item.id);
                            const key = ++version;
                            detail.textContent = '';
                            if (preview) {
                                previewId = null;
                                try {
                                    const msg = await preview(item.id);
                                    if (key === version) {
                                        detail.textContent = msg;
                                        previewId = item.id;
                                    }
                                } catch (err) {
                                    report(err);
                                }
                            }
                        };
                        row.append(
                            control,
                            node(
                                'span',
                                '',
                                [item.sourceName, item.title || item.url || t('Untitled')].filter(Boolean).join(' · ')
                            )
                        );
                        list.append(row);
                    }
                    if (result.hasMore) list.append(button('Load more', () => load(offset + result.limit)));
                    if (!list.childElementCount) list.append(node('p', 'oj-muted', t('No results')));
                } catch (err) {
                    report(err);
                }
            };
            input.oninput = () => {
                clearTimeout(timeout);
                controller?.abort();
                timeout = setTimeout(() => load(), 200);
            };
            cleanups.push(() => {
                clearTimeout(timeout);
                controller?.abort();
            });
            body.append(list, detail);
            void load();
        },
        label,
        async () => {
            if (!selected.size || (preview && !selected.has(previewId))) throw Error(t('Select a result first.'));
            return save([...selected]);
        }
    );
}

export function chooseStory(id, title, done) {
    picker({
        heading: 'Add to story',
        endpoint: '',
        label: 'Add to story',
        extra: () => editStory({ title, articleIds: [id] }, done),
        save: async ([target]) => {
            await api.storyWrite('/' + target + '/add', { articleIds: [id] });
            toast.success(t('Article added'));
        },
    });
}

export function addEntry(write) {
    choices('Add entry', [
        [
            'Existing article',
            () =>
                picker({
                    heading: 'Existing article',
                    endpoint: '/library',
                    label: 'Add articles',
                    multiple: true,
                    save: articleIds => write('add', { articleIds }),
                }),
            'newspaper',
        ],
        [
            'URL',
            () => {
                let input;
                dialog(
                    'URL',
                    body => {
                        input = field(body, 'Source URL', 'url', '', 'url', true);
                    },
                    'Add article',
                    async () => {
                        const result = await api.importArticles([input.value]);
                        if (!result.articleIds?.length) throw Error(t('Could not import URL'));
                        await write('add', { articleIds: result.articleIds });
                    }
                );
            },
            'link',
        ],
        ...['note', 'event', 'quote'].map(kind => [kind, () => editEntry({ kind }, write), icons[kind]]),
    ]);
}
export const icons = { note: 'pen', event: 'calendar', quote: 'quote-left' };

export function mergeStories(story, write) {
    picker({
        heading: 'Merge stories',
        endpoint: '',
        exclude: story.id,
        label: 'Merge stories',
        preview: async target => {
            const p = await api.stories('/' + story.id + '/merge', { target });
            return ['articles', 'duplicates', 'notes', 'events', 'quotes', 'pending']
                .map(k => p[k] + ' ' + t(k))
                .join(' · ');
        },
        save: async ([target]) => {
            if (!(await confirm('Merge stories', t('Archive this story and copy its contents to the selected story?'))))
                return false;
            await write('merge', { target });
        },
    });
}

export async function exportStory(s, format, personal = false) {
    const request = api.stories('/' + s.id + '/export', { format, personal });
    if (['sources', 'urls'].includes(format)) {
        // WebKit requires initiating the write during the original user gesture.
        if (globalThis.ClipboardItem && navigator.clipboard?.write) {
            const blob = request.then(data => new Blob([data], { type: 'text/plain' }));
            await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
        } else await navigator.clipboard.writeText(await request);
        toast.success(t('Copied'));
        return;
    }
    const data = await request;
    const md = format === 'markdown';
    await downloadExport({
        filename: 'story-' + s.id + (md ? '.md' : '.json'),
        mimeType: md ? 'text/markdown' : 'application/json',
        content: md ? data : JSON.stringify(data, null, 2),
    });
}
export function exportDialog(s) {
    let personal, format;
    dialog(
        'Export',
        body => {
            format = select(
                'format',
                [
                    ['markdown', 'Markdown'],
                    ['json', 'JSON'],
                    ['sources', t('Copy all sources')],
                    ['urls', t('Copy all URLs')],
                ],
                'markdown',
                'Export'
            );
            const label = node('label', 'story-option');
            personal = node('input');
            personal.type = 'checkbox';
            label.append(personal, t('Include personal entries'));
            format.onchange = () => {
                label.hidden = ['sources', 'urls'].includes(format.value);
            };
            body.append(format, label);
        },
        'Export',
        () => exportStory(s, format.value, personal.checked)
    );
}
