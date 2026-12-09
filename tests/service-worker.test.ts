import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Destination, RuntimeMessage, ShareUrlResponse } from '../src/shared/types.ts';
import { installChromeMock } from './helpers/chrome-mock.ts';

const mockEnv = installChromeMock();
const originalFetch = globalThis.fetch;

const { saveDestinations, savePreferences, getHistory } = await import('../src/shared/storage.ts');
await import('../src/background/service-worker.ts');

beforeEach(() => {
  mockEnv.resetState();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function sendShareMessage(destinationId: string, url: string): Promise<ShareUrlResponse> {
  const sendMessage = (mockEnv.chromeMock.runtime as {
    sendMessage: <TRes>(msg: RuntimeMessage) => Promise<TRes>;
  }).sendMessage;
  return sendMessage<ShareUrlResponse>({
    type: 'SHARE_URL',
    destinationId,
    url
  });
}

describe('service-worker: 右クリックメニュー (contextMenus) の動的構築', () => {
  it('onInstalled 発火時に有効な送信先が1件ある場合はダイレクト送信メニューを作成する', async () => {
    await saveDestinations([
      {
        id: 'single-form-dest',
        name: '共有したいニュース',
        type: 'google_form',
        enabled: true,
        endpointUrl: 'https://docs.google.com/forms/d/e/1/formResponse',
        urlFieldKey: 'entry.111'
      }
    ]);
    await mockEnv.events.onInstalled.emit({ reason: 'install' });
    await mockEnv.waitForLocks();

    assert.equal(mockEnv.createdMenus.length, 1);
    assert.equal(mockEnv.createdMenus[0].id, 'share-to:single-form-dest');
    assert.equal(mockEnv.createdMenus[0].title, 'リンク先URLを「共有したいニュース」へ送信');
    assert.deepEqual(mockEnv.createdMenus[0].contexts, ['link']);
  });

  it('有効な送信先が0件のときは設定画面誘導メニューを表示し、クリックでオプション画面を開く', async () => {
    await saveDestinations([]);
    await mockEnv.waitForLocks();

    assert.equal(mockEnv.createdMenus.length, 1);
    assert.equal(mockEnv.createdMenus[0].id, 'open-link-relay-options');
    assert.match(String(mockEnv.createdMenus[0].title), /URL共有先を設定する/);

    await mockEnv.events.contextMenusOnClicked.emit({
      menuItemId: 'open-link-relay-options'
    });
    assert.equal(mockEnv.getOpenedOptionsCount(), 1);
  });

  it('有効な送信先が2件以上かつ enablePageContext=true のとき種別バッジ付きメニューを link/page 両対応で並べる', async () => {
    await savePreferences({ enablePageContext: true });
    await saveDestinations([
      {
        id: 'form-1',
        name: '社内ナレッジ',
        type: 'google_form',
        enabled: true,
        endpointUrl: 'https://docs.google.com/forms/d/e/1/formResponse',
        urlFieldKey: 'entry.111'
      },
      {
        id: 'hook-1',
        name: 'Slack #random',
        type: 'webhook',
        enabled: true,
        endpointUrl: 'https://hooks.slack.com/triggers/1',
        urlFieldKey: 'url'
      },
      {
        id: 'disabled-1',
        name: '無効な送信先',
        type: 'webhook',
        enabled: false,
        endpointUrl: 'https://hooks.slack.com/triggers/2',
        urlFieldKey: 'url'
      }
    ]);
    await mockEnv.waitForLocks();

    assert.equal(mockEnv.createdMenus.length, 2);
    assert.equal(mockEnv.createdMenus[0].title, '[Form] 社内ナレッジ へ送信');
    assert.equal(mockEnv.createdMenus[1].title, '[Webhook] Slack #random へ送信');
    assert.deepEqual(mockEnv.createdMenus[0].contexts, ['link', 'page']);
  });
});

describe('service-worker: Googleフォーム送信・検証・通知フィードバック', () => {
  const gformDest: Destination = {
    id: 'gform-dest',
    name: 'AI記事フォーム',
    type: 'google_form',
    enabled: true,
    endpointUrl: 'https://docs.google.com/forms/d/e/1FAIpQLTest/formResponse',
    urlFieldKey: 'entry.10001',
    extraFields: [{ key: 'entry.20002', value: '共有リンク: {{url}}' }]
  };

  it('右クリックから Googleフォームへ正常POSTし、履歴・OKバッジ・通知・消去アラームを処理する', async () => {
    await saveDestinations([gformDest]);
    await savePreferences({ stripTrackingParams: true, showNotifications: true });

    let capturedRequest: { url: string; init?: RequestInit } | null = null;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      capturedRequest = { url: String(url), init };
      return {
        ok: true,
        status: 200,
        url: gformDest.endpointUrl,
        async text() {
          return '<html><body>回答を記録しました。</body></html>';
        }
      };
    }) as unknown as typeof fetch;

    await mockEnv.events.contextMenusOnClicked.emit({
      menuItemId: 'share-to:gform-dest',
      linkUrl: 'https://example.com/news?id=7&utm_source=rss'
    });

    assert.ok(capturedRequest);
    const req = capturedRequest as { url: string; init?: RequestInit };
    assert.equal(req.url, gformDest.endpointUrl);
    assert.equal(req.init?.method, 'POST');
    assert.equal(req.init?.credentials, 'omit');

    const sentParams = new URLSearchParams(String(req.init?.body));
    assert.equal(sentParams.get('entry.10001'), 'https://example.com/news?id=7');
    assert.equal(sentParams.get('entry.20002'), '共有リンク: https://example.com/news?id=7');
    assert.equal(sentParams.get('fvv'), '1');
    assert.equal(sentParams.get('pageHistory'), '0');

    // バッジ・通知・履歴の確認
    assert.equal(mockEnv.badgeState.text, 'OK');
    assert.equal(mockEnv.badgeState.color, '#188038');
    assert.equal(mockEnv.createdNotifications.length, 1);
    assert.match(String(mockEnv.createdNotifications[0].title), /送信完了: AI記事フォーム/);

    const history = await getHistory();
    assert.equal(history.length, 1);
    assert.equal(history[0].ok, true);
    assert.equal(history[0].targetUrl, 'https://example.com/news?id=7');

    // アラーム発火時にバッジがクリアされること
    assert.equal(mockEnv.createdAlarms[0].name, 'clear-status-badge');
    await mockEnv.events.onAlarm.emit({ name: 'clear-status-badge' });
    assert.equal(mockEnv.badgeState.text, '');
  });

  it('HTTP 200 でも HTML 内に name="fvv" が残存している場合はバリデーションエラーとして検知する', async () => {
    await saveDestinations([gformDest]);

    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      url: gformDest.endpointUrl,
      async text() {
        return '<html><body><form><input type="hidden" name="fvv" value="1"></form></body></html>';
      }
    })) as unknown as typeof fetch;

    const res = await sendShareMessage('gform-dest', 'https://example.com/test');

    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.match(res.error, /入力検証エラー/);
    }
    assert.equal(mockEnv.badgeState.text, 'ERR');
    assert.equal(mockEnv.badgeState.color, '#d93025');

    const history = await getHistory();
    assert.equal(history.length, 1);
    assert.equal(history[0].ok, false);
    assert.match(history[0].errorMessage, /入力検証エラー/);
  });
});

describe('service-worker: JSON Webhook 送信と不正URLガード', () => {
  const webhookDest: Destination = {
    id: 'slack-dest',
    name: 'Slack Incoming',
    type: 'webhook',
    enabled: true,
    endpointUrl: 'https://hooks.slack.com/services/T00/B00/XXX',
    urlFieldKey: 'url',
    extraFields: [{ key: 'text', value: '新着リンク: <{{url}}>' }]
  };

  it('SHARE_URL メッセージ経由で Slack / JSON Webhook へ JSON ペイロードを POST 送信する', async () => {
    await saveDestinations([webhookDest]);

    let capturedBody: Record<string, unknown> | null = null;
    let capturedHeaders: Record<string, string> | null = null;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      capturedHeaders = (init?.headers ?? null) as Record<string, string> | null;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return {
        ok: true,
        status: 200,
        async text() {
          return 'ok';
        }
      };
    }) as unknown as typeof fetch;

    const res = await sendShareMessage('slack-dest', 'https://developer.chrome.com/docs/extensions');

    assert.equal(res.ok, true);
    assert.match(capturedHeaders?.['Content-Type'] ?? '', /application\/json/);
    assert.deepEqual(capturedBody, {
      url: 'https://developer.chrome.com/docs/extensions',
      text: '新着リンク: <https://developer.chrome.com/docs/extensions>'
    });
    assert.equal(mockEnv.badgeState.text, 'OK');
  });

  it('Webhook が HTTP エラーを返した場合は失敗レスポンスと ERR バッジを返す', async () => {
    await saveDestinations([webhookDest]);

    globalThis.fetch = (async () => ({
      ok: false,
      status: 403,
      async text() {
        return 'invalid_token';
      }
    })) as unknown as typeof fetch;

    const res = await sendShareMessage('slack-dest', 'https://example.com');

    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.match(res.error, /HTTP 403: invalid_token/);
    }
    assert.equal(mockEnv.badgeState.text, 'ERR');
  });

  it('javascript: などの非HTTP URLは fetch を実行せずに拒否する', async () => {
    await saveDestinations([webhookDest]);

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error('should not be called');
    }) as unknown as typeof fetch;

    const res = await sendShareMessage('slack-dest', 'javascript:alert(1)');

    assert.equal(fetchCalled, false);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.match(res.error, /HTTP\/HTTPS以外のリンク/);
    }
    assert.equal(mockEnv.badgeState.text, 'ERR');
  });
});
