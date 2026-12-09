import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Destination } from '../src/shared/types.ts';
import { installChromeMock } from './helpers/chrome-mock.ts';

const mockEnv = installChromeMock();

const {
  MAX_HISTORY_ITEMS,
  DEFAULT_DESTINATIONS,
  DEFAULT_PREFERENCES,
  ensureStorageInitialized,
  getDestinations,
  saveDestinations,
  getPreferences,
  savePreferences,
  getHistory,
  appendHistory,
  clearHistory,
  cleanTargetUrl
} = await import('../src/shared/storage.ts');

beforeEach(() => {
  mockEnv.resetState();
});

describe('storage: 初期化・送信先・設定の永続化', () => {
  it('初回アクセス時にデフォルトの送信先と設定が投入される', async () => {
    await ensureStorageInitialized();
    const destinations = await getDestinations();
    const preferences = await getPreferences();

    assert.deepEqual(destinations, DEFAULT_DESTINATIONS);
    assert.deepEqual(preferences, DEFAULT_PREFERENCES);
  });

  it('送信先の保存と上書き取得が正しく行われる', async () => {
    const customDestinations: Destination[] = [
      {
        id: 'slack-1',
        name: 'Slack #tech-news',
        type: 'webhook',
        enabled: true,
        viewformUrl: '',
        endpointUrl: 'https://hooks.slack.com/triggers/T000/B000/xxxx',
        urlFieldKey: 'url',
        urlFieldLabel: '',
        extraFields: [{ key: 'channel', value: 'tech' }]
      }
    ];

    await saveDestinations(customDestinations);
    const loaded = await getDestinations();
    assert.deepEqual(loaded, customDestinations);
  });

  it('savePreferences は部分更新を既存設定とマージして保存する', async () => {
    await savePreferences({ stripTrackingParams: true });
    const afterFirst = await getPreferences();
    assert.equal(afterFirst.stripTrackingParams, true);
    assert.equal(afterFirst.showNotifications, true);
    assert.equal(afterFirst.enablePageContext, false);

    await savePreferences({ enablePageContext: true, showNotifications: false });
    const afterSecond = await getPreferences();
    assert.deepEqual(afterSecond, {
      enablePageContext: true,
      showNotifications: false,
      stripTrackingParams: true
    });
  });
});

describe('storage: 送信履歴のローテーションと消去', () => {
  it(`履歴は最新順で先頭に追加され、最大 ${MAX_HISTORY_ITEMS} 件に制限される`, async () => {
    for (let i = 1; i <= MAX_HISTORY_ITEMS + 5; i++) {
      await appendHistory({
        targetUrl: `https://example.com/article-${i}`,
        destinationId: 'dest-1',
        destinationName: 'Test Dest',
        destinationType: 'webhook',
        ok: true,
        errorMessage: ''
      });
    }

    const history = await getHistory();
    assert.equal(history.length, MAX_HISTORY_ITEMS);
    assert.equal(history[0].targetUrl, `https://example.com/article-${MAX_HISTORY_ITEMS + 5}`);
    assert.equal(history.at(-1)?.targetUrl, 'https://example.com/article-6');
    assert.ok(history[0].id);
    assert.equal(typeof history[0].timestamp, 'number');

    await clearHistory();
    assert.deepEqual(await getHistory(), []);
  });
});

describe('storage: cleanTargetUrl', () => {
  it('shouldStrip=false のときはクエリパラメータを維持する', () => {
    const raw = '  https://example.com/post?id=10&utm_source=twitter&fbclid=abc123  ';
    assert.equal(
      cleanTargetUrl(raw, false),
      'https://example.com/post?id=10&utm_source=twitter&fbclid=abc123'
    );
  });

  it('shouldStrip=true のときは追跡用パラメータのみ除去し通常のクエリを残す', () => {
    const raw =
      'https://example.com/post?id=10&utm_source=x&UTM_MEDIUM=social&fbclid=1&gclid=2&mc_eid=3&igshid=4&ref_src=5&page=2';
    assert.equal(cleanTargetUrl(raw, true), 'https://example.com/post?id=10&page=2');
  });

  it('HTTP/HTTPS 以外のスキームや不正な文字列を拒否する', () => {
    assert.throws(() => cleanTargetUrl('not a url', false), /有効なURLではありません/);
    assert.throws(() => cleanTargetUrl('javascript:alert(1)', false), /HTTP\/HTTPS以外のリンク/);
    assert.throws(() => cleanTargetUrl('mailto:test@example.com', false), /HTTP\/HTTPS以外のリンク/);
    assert.throws(() => cleanTargetUrl('chrome://extensions', false), /HTTP\/HTTPS以外のリンク/);
  });
});
