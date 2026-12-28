import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import de from '../de.js';
import { bindMarkup, countText, language, localizeMessage, setLanguage, t } from '../i18n.js';
import { analyticsNumber } from './analytics.js';
import { formatTriageTime } from './format.js';

test('all translated copy keeps the interpolation variables', () => {
    const variables = value => (value.match(/{{\w+}}/g) || []).sort();
    for (const [key, translation] of Object.entries(de)) {
        assert.ok(translation.trim());
        assert.deepEqual(variables(translation), variables(t(key)), key);
    }
});

test('locale changes affect dates, counts and labels without translating reader data', () => {
    const { document } = parseHTML(
        '<html><body><label>Settings</label><input placeholder="Search articles…"><div></div></body></html>'
    );
    const translate = bindMarkup(document.body);
    const input = document.querySelector('input');
    input.value = 'Settings';
    document.querySelector('div').textContent = 'Settings';
    const yesterday = new Date(2026, 9, 2, 9, 30);
    const today = new Date(2026, 9, 3, 10, 0);
    setLanguage('de');
    translate();
    assert.equal(document.querySelector('label').textContent, 'Einstellungen');
    assert.equal(input.placeholder, 'Artikel suchen…');
    assert.equal(input.value, 'Settings');
    assert.equal(document.querySelector('div').textContent, 'Settings');
    assert.equal(
        t('Open {{title}}', { title: '<em>{{title}} & $t(Settings)</em>' }),
        '„<em>{{title}} & $t(Settings)</em>“ öffnen'
    );
    assert.equal(localizeMessage('Feed URL already exists'), 'Diese Feed-URL ist bereits vorhanden.');
    assert.equal(localizeMessage('Publisher: $t(Settings)'), 'Publisher: $t(Settings)');
    assert.equal(countText('sources', 1), '1 Quelle');
    assert.equal(countText('sources', 2100), '2.100 Quellen');
    assert.equal(analyticsNumber(1234.5), '1.234,5');
    assert.equal(formatTriageTime(yesterday, today), 'Gestern · 09:30');
    setLanguage('unsupported');
    translate();
    assert.equal(language(), 'en');
    assert.equal(input.placeholder, 'Search articles…');
    assert.equal(document.querySelector('label').textContent, 'Settings');
    assert.equal(countText('sources', 2), '2 sources');
    assert.equal(analyticsNumber(1234.5), '1,234.5');
    assert.equal(formatTriageTime(yesterday, today), 'Yesterday · 09:30');
});
