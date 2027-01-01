import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeDeckTag,
  parsePrivateDeckFile,
  buildPrivateDeckRows,
  mergePrivateDecks,
} from '../js/private-decks.js';
import { mergeSyncPayloads } from '../js/sync-merge.js';
import { ADMIN_UIDS, isAdminUid } from '../js/firebase-config.js';

const MOCK_VOCAB = {
  '爸爸|bàba': ['爸爸', 'bàba', 'dad', 'Noun', 'Family & People'],
  '爱|ài': ['爱', 'ài', 'love', 'Verb', 'Emotions & Personality'],
  '谢谢|xièxie': ['谢谢', 'xièxie', 'thank you', 'Verb', 'Greetings & Phrases'],
};

describe('account-private decks (Firestore-only, chapter-tagged)', () => {
  it('sanitizes deck tags and rejects built-in reserved names', () => {
    assert.equal(sanitizeDeckTag(' sc-1 '), 'SC-1');
    assert.equal(sanitizeDeckTag('SuperChinese_L1'), 'SUPERCHINESE_L1');
    assert.equal(sanitizeDeckTag('hsk1'), '');
    assert.equal(sanitizeDeckTag('ES1'), '');
    assert.equal(sanitizeDeckTag(''), '');
  });

  it('parses multi-deck CSV with chapters and auto-links overlapping words to canonical VOCAB', () => {
    const csv = [
      'deck,hanzi,pinyin,meaning,chapter',
      'SC1,爸爸,bàba,father,2',
      'SC1,爱,ài,to love,3',
      'SC1,超中文,chāozhōngwén,SuperChinese,1',
      'SC2,谢谢,xièxie,thanks,1',
    ].join('\n');

    const decks = parsePrivateDeckFile(csv, 'superchinese.csv', MOCK_VOCAB, '', 1000);
    assert.equal(decks.length, 2);

    const sc1 = decks.find((d) => d.id === 'SC1');
    assert.ok(sc1);
    assert.equal(sc1.items.length, 3);
    // 爸爸 and 爱 auto-linked to canonical VOCAB IDs with their chapters preserved
    assert.deepEqual(sc1.items[0], { id: '爸爸|bàba', chapter: 2 });
    assert.deepEqual(sc1.items[1], { id: '爱|ài', chapter: 3 });
    // Unknown word kept inline with full fields
    assert.deepEqual(sc1.items[2], { c: '超中文', p: 'chāozhōngwén', m: 'SuperChinese', chapter: 1 });

    // Expanding to deck rows inherits canonical VOCAB meanings for linked words
    const rows = buildPrivateDeckRows({ SC1: sc1 }, MOCK_VOCAB);
    assert.deepEqual(rows.SC1[0], ['爸爸', 'bàba', 'dad', 'Noun', 'Family & People', 2]);
    assert.deepEqual(rows.SC1[2], ['超中文', 'chāozhōngwén', 'SuperChinese', null, null, 1]);
  });

  it('supports minimal hanzi,chapter CSV and JSON deck formats', () => {
    const minimalCsv = '爸爸,1\n谢谢,2\n';
    const [csvDeck] = parsePrivateDeckFile(minimalCsv, 'SC1.csv', MOCK_VOCAB, '', 2000);
    assert.equal(csvDeck.id, 'SC1');
    assert.deepEqual(csvDeck.items, [
      { id: '爸爸|bàba', chapter: 1 },
      { id: '谢谢|xièxie', chapter: 2 },
    ]);

    const json = JSON.stringify({
      id: 'SC3',
      name: 'SuperChinese Level 3',
      items: [['爱|ài', 4], { c: '加油', p: 'jiāyóu', m: 'keep going', chapter: 5 }],
    });
    const [jsonDeck] = parsePrivateDeckFile(json, 'sc3.json', MOCK_VOCAB, '', 3000);
    assert.equal(jsonDeck.id, 'SC3');
    assert.equal(jsonDeck.items.length, 2);
    assert.deepEqual(jsonDeck.items[0], { id: '爱|ài', chapter: 4 });
  });

  it('merges private decks across devices with tombstone deletion support', () => {
    const localDecks = {
      SC1: { id: 'SC1', name: 'SC1', updatedAt: 1000, items: [{ id: '爸爸|bàba', chapter: 1 }] },
    };
    const remoteDecks = {
      SC1: { id: 'SC1', name: 'SC1', updatedAt: 1000, items: [{ id: '爸爸|bàba', chapter: 1 }] },
      SC2: { id: 'SC2', name: 'SC2', updatedAt: 2000, items: [{ id: '爱|ài', chapter: 1 }] },
    };
    // Device A deleted SC1 at t=1500
    const { privateDecks, deletedPrivateDecks } = mergePrivateDecks(
      {},
      remoteDecks,
      { SC1: 1500 },
      {},
    );
    assert.equal(privateDecks.SC1, undefined, 'deleted SC1 should stay deleted after merge');
    assert.ok(privateDecks.SC2, 'undeleted SC2 from remote should be preserved');
    assert.equal(deletedPrivateDecks.SC1, 1500);

    // Also verify integration through mergeSyncPayloads
    const merged = mergeSyncPayloads(
      { updatedAt: 3000, privateDecks: localDecks, deletedPrivateDecks: {} },
      { updatedAt: 2500, privateDecks: remoteDecks, deletedPrivateDecks: { SC1: 1500 } },
      3000,
    );
    assert.equal(merged.privateDecks.SC1, undefined);
    assert.ok(merged.privateDecks.SC2);
  });

  it('restricts private decks UI strictly to configured ADMIN_UIDS', () => {
    assert.ok(ADMIN_UIDS.includes('PEEmh4B6NdaScIDZqWrePHb1Q682'));
    assert.equal(isAdminUid('PEEmh4B6NdaScIDZqWrePHb1Q682'), true);
    assert.equal(isAdminUid('some-other-user-uid'), false);
    assert.equal(isAdminUid(''), false);
    assert.equal(isAdminUid(null), false);
  });
});
