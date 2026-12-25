import assert from 'node:assert/strict';
import test from 'node:test';
import { clusterDigestArticles, createDigestFingerprint } from './digest.js';

// Derived from the case15 and case91 vectors in simhash-fast's compatibility tests.
const weightedHash = '010000011000100110100010111100011101111010001111110000100000';
const reversedHash = '01000001000000010010000010000001110111101000010100000010';

test('fingerprint-v1 preserves token order, frequency weights and variable hash width', () => {
    assert.equal(createDigestFingerprint({ title: 'Case15 Case91', teaser: 'Case15' }).hash, weightedHash);
    assert.equal(createDigestFingerprint({ title: 'Case91 Case15' }).hash, reversedHash);
    assert.equal(createDigestFingerprint({ title: '123' }).hash, null);
});

test('mixed stored and fresh fingerprints use the incoming hash width for similarity', () => {
    const stored = {
        url: 'https://one.test/story',
        publishedAt: '2026-12-01T12:00:00Z',
        digestFingerprintJson: JSON.stringify({
            hash: weightedHash,
            tokens: ['case15', 'case91'],
            titleAnchors: ['case15', 'case91'],
        }),
    };
    const fresh = {
        title: 'Case91 Case15',
        url: 'https://two.test/story',
        publishedAt: '2026-12-03T12:00:00Z',
    };

    // Outside the soft match window, 45/56 clears the strict threshold of 0.76 but 45/60 does not.
    assert.equal(clusterDigestArticles([stored, fresh]).length, 1);
    assert.equal(clusterDigestArticles([fresh, stored]).length, 2);
});

test('recomputes non-string stored hashes before comparing them', () => {
    const article = {
        title: 'Case91 Case15',
        digestFingerprintJson: JSON.stringify({ hash: [1, 2], tokens: [], titleAnchors: [] }),
    };
    assert.equal(createDigestFingerprint(article).hash, reversedHash);
});
