/**
 * Link Relay - Background Service Worker (Manifest V3)
 * - 右クリックメニュー (contextMenus) の動的生成とクリック時の即時POST送信
 * - Googleフォーム (formResponse) および Slack Webhook / 汎用JSON Webhook 対応
 * - 送信完了時の通知 (chrome.notifications) とバッジフィードバック (chrome.alarms で自動消去)
 */

import type { Destination, RuntimeMessage, ShareUrlResponse, ShareUrlResult } from '../shared/types.ts';
import {
  STORAGE_KEYS,
  ensureStorageInitialized,
  getDestinations,
  getPreferences,
  appendHistory,
  cleanTargetUrl
} from '../shared/storage.ts';

const MENU_PREFIX = 'share-to:';
const MENU_OPEN_OPTIONS_ID = 'open-link-relay-options';
const ALARM_CLEAR_BADGE = 'clear-status-badge';

/**
 * 現在の設定・有効な送信先リストから右クリックメニューを再構築する
 * Web Locks API によりグローバル変数を使わず並列呼び出しを直列化
 */
async function scheduleRebuildContextMenus(): Promise<void> {
  try {
    await navigator.locks.request('link-relay-context-menus', async () => {
      await rebuildContextMenusInternal();
    });
  } catch (err) {
    console.error('Failed to rebuild context menus:', err);
  }
}

async function rebuildContextMenusInternal(): Promise<void> {
  const [destinations, preferences] = await Promise.all([getDestinations(), getPreferences()]);
  const enabledDestinations = destinations.filter((d) => d.enabled);
  const contexts: [`${chrome.contextMenus.ContextType}`, ...`${chrome.contextMenus.ContextType}`[]] =
    preferences.enablePageContext ? ['link', 'page'] : ['link'];

  await new Promise<void>((resolve) => {
    chrome.contextMenus.removeAll(() => {
      // lastError があってもクリアして続行
      void chrome.runtime.lastError;
      resolve();
    });
  });

  if (enabledDestinations.length === 0) {
    chrome.contextMenus.create(
      {
        id: MENU_OPEN_OPTIONS_ID,
        title: 'URL共有先を設定する (Link Relay)',
        contexts
      },
      () => void chrome.runtime.lastError
    );
    return;
  }

  if (enabledDestinations.length === 1) {
    const dest = enabledDestinations[0];
    const titlePrefix = preferences.enablePageContext ? 'URL' : 'リンク先URL';
    chrome.contextMenus.create(
      {
        id: `${MENU_PREFIX}${dest.id}`,
        title: `${titlePrefix}を「${dest.name}」へ送信`,
        contexts
      },
      () => void chrome.runtime.lastError
    );
    return;
  }

  for (const dest of enabledDestinations) {
    const badge = dest.type === 'google_form' ? '[Form]' : '[Webhook]';
    chrome.contextMenus.create(
      {
        id: `${MENU_PREFIX}${dest.id}`,
        title: `${badge} ${dest.name} へ送信`,
        contexts
      },
      () => void chrome.runtime.lastError
    );
  }
}

/**
 * Googleフォームの formResponse エンドポイントへ POST 送信する
 */
async function postToGoogleForm(destination: Destination, targetUrl: string): Promise<void> {
  if (!destination.endpointUrl || !destination.urlFieldKey) {
    throw new Error('Googleフォームのエンドポイントまたは entry ID が未設定です。');
  }

  const params = new URLSearchParams();
  params.set(destination.urlFieldKey, targetUrl);

  if (Array.isArray(destination.extraFields)) {
    for (const field of destination.extraFields) {
      const key = (field?.key || '').trim();
      const rawVal = String(field?.value ?? '');
      if (key) {
        params.append(key, rawVal.replaceAll('{{url}}', targetUrl));
      }
    }
  }

  // Googleフォーム標準のhiddenパラメータ
  params.set('fvv', '1');
  params.set('pageHistory', '0');

  const response = await fetch(destination.endpointUrl, {
    method: 'POST',
    credentials: 'omit',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
    },
    body: params.toString()
  });

  if (response.url.includes('accounts.google.com')) {
    throw new Error('フォーム側でGoogleログインが要求されました（公開設定を確認してください）。');
  }

  const html = await response.text();

  if (!response.ok) {
    if (response.status === 400) {
      throw new Error('必須項目の不足または入力値エラーにより拒否されました (HTTP 400)。');
    }
    throw new Error(`Googleフォーム送信失敗 (HTTP ${response.status})`);
  }

  // 送信が受理された確認画面では <input type="hidden" name="fvv"> が消える。残っている場合はバリデーションエラー再表示
  if (html.includes('name="fvv"')) {
    throw new Error(
      'フォームの入力検証エラーにより回答が記録されませんでした。entry IDや必須項目を確認してください。'
    );
  }
}

/**
 * Slack Workflow Webhook / Incoming Webhook / 汎用JSON Webhook へ POST 送信する
 */
async function postToJsonWebhook(destination: Destination, targetUrl: string): Promise<void> {
  if (!destination.endpointUrl) {
    throw new Error('Webhook URL が未設定です。');
  }

  const keyName = (destination.urlFieldKey || 'url').trim();
  const payload: Record<string, string> = {
    [keyName]: targetUrl
  };

  if (Array.isArray(destination.extraFields)) {
    for (const field of destination.extraFields) {
      const key = (field?.key || '').trim();
      const rawVal = String(field?.value ?? '');
      if (key) {
        payload[key] = rawVal.replaceAll('{{url}}', targetUrl);
      }
    }
  }

  const response = await fetch(destination.endpointUrl, {
    method: 'POST',
    credentials: 'omit',
    headers: {
      'Content-Type': 'application/json;charset=UTF-8'
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const bodyText = (await response.text()).slice(0, 120);
    throw new Error(
      `Webhook送信失敗 (HTTP ${response.status}${bodyText ? `: ${bodyText}` : ''})`
    );
  }
}

/**
 * バッジ表示と通知によるユーザーフィードバック
 */
async function notifyUserFeedback({
  ok,
  title,
  message,
  showNotifications
}: {
  ok: boolean;
  title: string;
  message: string;
  showNotifications: boolean;
}): Promise<void> {
  await chrome.action.setBadgeText({ text: ok ? 'OK' : 'ERR' });
  await chrome.action.setBadgeBackgroundColor({ color: ok ? '#188038' : '#d93025' });
  await chrome.alarms.create(ALARM_CLEAR_BADGE, { delayInMinutes: 0.5 });

  if (!showNotifications) return;

  try {
    await chrome.notifications.create(`share-${Date.now()}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title,
      message
    });
  } catch (err) {
    console.warn('Notification display skipped:', err);
  }
}

/**
 * 指定された送信先へURLをPOSTし、履歴保存とユーザー通知を行う共通関数
 */
async function executeShareUrl(destinationId: string, rawUrl: string): Promise<ShareUrlResult> {
  const [destinations, preferences] = await Promise.all([getDestinations(), getPreferences()]);
  const destination = destinations.find((d) => d.id === destinationId);

  if (!destination) {
    throw new Error('指定された送信先が見つかりません。');
  }

  let targetUrl: string;
  try {
    targetUrl = cleanTargetUrl(rawUrl, preferences.stripTrackingParams);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await notifyUserFeedback({
      ok: false,
      title: '送信できないURLです',
      message: msg,
      showNotifications: preferences.showNotifications
    });
    throw err;
  }

  // 送信中バッジ
  await chrome.action.setBadgeText({ text: '...' });
  await chrome.action.setBadgeBackgroundColor({ color: '#4f46e5' });

  try {
    if (destination.type === 'google_form') {
      await postToGoogleForm(destination, targetUrl);
    } else if (destination.type === 'webhook') {
      await postToJsonWebhook(destination, targetUrl);
    } else {
      throw new Error(`未対応の送信先タイプです: ${String(destination.type)}`);
    }

    await appendHistory({
      targetUrl,
      destinationId: destination.id,
      destinationName: destination.name,
      destinationType: destination.type,
      ok: true,
      errorMessage: ''
    });

    await notifyUserFeedback({
      ok: true,
      title: `送信完了: ${destination.name}`,
      message: targetUrl,
      showNotifications: preferences.showNotifications
    });

    return { ok: true, targetUrl, destinationName: destination.name };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);

    await appendHistory({
      targetUrl,
      destinationId: destination.id,
      destinationName: destination.name,
      destinationType: destination.type,
      ok: false,
      errorMessage
    });

    await notifyUserFeedback({
      ok: false,
      title: `送信失敗: ${destination.name}`,
      message: errorMessage,
      showNotifications: preferences.showNotifications
    });

    throw err;
  }
}

function isRuntimeMessage(message: unknown): message is RuntimeMessage {
  if (typeof message !== 'object' || message === null) return false;
  const candidate = message as { type?: unknown };
  return candidate.type === 'SHARE_URL' || candidate.type === 'REBUILD_MENUS';
}

// --- トップレベルでの同期イベントリスナー登録 (Manifest V3 必須ルール) ---

chrome.runtime.onInstalled.addListener(async () => {
  await ensureStorageInitialized();
  await scheduleRebuildContextMenus();
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureStorageInitialized();
  await scheduleRebuildContextMenus();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes[STORAGE_KEYS.DESTINATIONS] || changes[STORAGE_KEYS.PREFERENCES]) {
    void scheduleRebuildContextMenus();
  }
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_CLEAR_BADGE) {
    await chrome.action.setBadgeText({ text: '' });
  }
});

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId === MENU_OPEN_OPTIONS_ID) {
    await chrome.runtime.openOptionsPage();
    return;
  }

  if (typeof info.menuItemId === 'string' && info.menuItemId.startsWith(MENU_PREFIX)) {
    const destinationId = info.menuItemId.slice(MENU_PREFIX.length);
    const rawUrl = info.linkUrl || info.pageUrl || '';
    try {
      await executeShareUrl(destinationId, rawUrl);
    } catch (err) {
      console.error('Share failed from context menu:', err);
    }
  }
});

chrome.runtime.onMessage.addListener(
  (
    message: unknown,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response: ShareUrlResponse | { ok: true }) => void
  ) => {
    if (!isRuntimeMessage(message)) {
      return false;
    }

    if (message.type === 'SHARE_URL') {
      void (async () => {
        try {
          const result = await executeShareUrl(message.destinationId, message.url);
          sendResponse({ ok: true, result });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          });
        }
      })();
      return true;
    }

    if (message.type === 'REBUILD_MENUS') {
      void (async () => {
        await scheduleRebuildContextMenus();
        sendResponse({ ok: true });
      })();
      return true;
    }

    return false;
  }
);
