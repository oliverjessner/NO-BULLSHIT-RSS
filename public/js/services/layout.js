import { dom } from '../ui/dom.js';
import { store } from '../state/store.js';
import { STORAGE_KEYS } from '../config.js';

function render() {
    dom.feed.list.classList.toggle('is-list', store.ui.listLayout);
    dom.feed.layoutSwitch.checked = !store.ui.listLayout;
    dom.feed.layoutLabels.forEach(label => {
        label.classList.toggle('is-active', label.dataset.layout === (store.ui.listLayout ? 'list' : 'cards'));
    });
}

export function initLayout({ onChange = () => {} } = {}) {
    dom.feed.layoutSwitch.addEventListener('change', () => {
        store.ui.listLayout = !dom.feed.layoutSwitch.checked;
        localStorage.setItem(STORAGE_KEYS.layout, store.ui.listLayout ? 'list' : 'cards');
        render();
        onChange();
    });
    render();
}
