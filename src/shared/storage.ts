/**
 * chrome.storage.local を使った送信先（Destinations）・設定・送信履歴の永続化モジュール
 * Service Worker の再起動に備え、インメモリ状態を持たず常にストレージから読み書きします。
 */

import type { Destination, HistoryEntryInput, HistoryRecord, Preferences } from './types.ts';
import { DEFAULT_DESTINATIONS } from './default-destinations.ts';

export { DEFAULT_DESTINATIONS };

export const STORAGE_KEYS = {
  DESTINATIONS: 'destinations',
  PREFERENCES: 'preferences',
  HISTORY: 'history',
  INITIALIZED: 'initialized'
} as const;

export const MAX_HISTORY_ITEMS = 30;

export const DEFAULT_PREFERENCES: Preferences = {
  enablePageContext: false,
  showNotifications: true,
  stripTrackingParams: false
};

const TRACKING_PARAM_PATTERNS: readonly RegExp[] = [
  /^utm_/i,
  /^fbclid$/i,
  /^gclid$/i,
  /^mc_eid$/i,
  /^igshid$/i,
  /^ref_src$/i
];

/**
 * 初回起動時にデフォルト設定を投入する
 */
export async function ensureStorageInitialized(): Promise<void> {
  const data = await chrome.storage.local.get([
    STORAGE_KEYS.INITIALIZED,
    STORAGE_KEYS.DESTINATIONS,
    STORAGE_KEYS.PREFERENCES
  ]);

  if (!data[STORAGE_KEYS.INITIALIZED]) {
    const destinations = Array.isArray(data[STORAGE_KEYS.DESTINATIONS])
      ? (data[STORAGE_KEYS.DESTINATIONS] as Destination[])
      : DEFAULT_DESTINATIONS;
    const storedPrefs = (data[STORAGE_KEYS.PREFERENCES] ?? {}) as Partial<Preferences>;
    const preferences: Preferences = {
      ...DEFAULT_PREFERENCES,
      ...storedPrefs
    };
    await chrome.storage.local.set({
      [STORAGE_KEYS.INITIALIZED]: true,
      [STORAGE_KEYS.DESTINATIONS]: destinations,
      [STORAGE_KEYS.PREFERENCES]: preferences
    });
  }
}

/**
 * 送信先一覧を取得する
 */
export async function getDestinations(): Promise<Destination[]> {
  await ensureStorageInitialized();
  const data = await chrome.storage.local.get(STORAGE_KEYS.DESTINATIONS);
  const destinations = data[STORAGE_KEYS.DESTINATIONS];
  return Array.isArray(destinations) ? (destinations as Destination[]) : [];
}

/**
 * 送信先一覧を保存する
 */
export async function saveDestinations(destinations: Destination[]): Promise<void> {
  await chrome.storage.local.set({
    [STORAGE_KEYS.INITIALIZED]: true,
    [STORAGE_KEYS.DESTINATIONS]: destinations
  });
}

/**
 * 全体設定を取得する
 */
export async function getPreferences(): Promise<Preferences> {
  await ensureStorageInitialized();
  const data = await chrome.storage.local.get(STORAGE_KEYS.PREFERENCES);
  const stored = (data[STORAGE_KEYS.PREFERENCES] ?? {}) as Partial<Preferences>;
  return {
    ...DEFAULT_PREFERENCES,
    ...stored
  };
}

/**
 * 全体設定を保存する
 */
export async function savePreferences(partialPrefs: Partial<Preferences>): Promise<Preferences> {
  const current = await getPreferences();
  const updated: Preferences = { ...current, ...partialPrefs };
  await chrome.storage.local.set({
    [STORAGE_KEYS.PREFERENCES]: updated
  });
  return updated;
}

/**
 * 送信履歴を取得する
 */
export async function getHistory(): Promise<HistoryRecord[]> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.HISTORY);
  const history = data[STORAGE_KEYS.HISTORY];
  return Array.isArray(history) ? (history as HistoryRecord[]) : [];
}

/**
 * 送信履歴を先頭に追加する
 */
export async function appendHistory(entry: HistoryEntryInput): Promise<HistoryRecord> {
  const history = await getHistory();
  const record: HistoryRecord = {
    id: crypto.randomUUID(),
    timestamp: Date.now(),
    ...entry
  };
  const updated = [record, ...history].slice(0, MAX_HISTORY_ITEMS);
  await chrome.storage.local.set({
    [STORAGE_KEYS.HISTORY]: updated
  });
  return record;
}

/**
 * 送信履歴をすべて消去する
 */
export async function clearHistory(): Promise<void> {
  await chrome.storage.local.set({
    [STORAGE_KEYS.HISTORY]: []
  });
}

/**
 * トラッキングパラメータ除去オプションが有効な場合にURLをクリーンアップする
 */
export function cleanTargetUrl(rawUrl: string, shouldStrip: boolean): string {
  const trimmed = (rawUrl || '').trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('有効なURLではありません。');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`HTTP/HTTPS以外のリンク（${parsed.protocol}）は送信できません。`);
  }

  if (shouldStrip) {
    const keysToDelete: string[] = [];
    for (const key of parsed.searchParams.keys()) {
      if (TRACKING_PARAM_PATTERNS.some((rx) => rx.test(key))) {
        keysToDelete.push(key);
      }
    }
    for (const key of keysToDelete) {
      parsed.searchParams.delete(key);
    }
  }

  return parsed.toString();
}
