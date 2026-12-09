import type { Destination, HistoryRecord, RuntimeMessage, ShareUrlResponse } from '../shared/types.ts';
import {
  STORAGE_KEYS,
  getDestinations,
  saveDestinations,
  getHistory,
  clearHistory
} from '../shared/storage.ts';

function getRequiredElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Required element #${id} was not found.`);
  }
  return el as T;
}

const shareForm = getRequiredElement<HTMLFormElement>('quick-share-form');
const urlInput = getRequiredElement<HTMLInputElement>('share-url-input');
const destSelect = getRequiredElement<HTMLSelectElement>('destination-select');
const sendBtn = getRequiredElement<HTMLButtonElement>('quick-send-btn');
const statusBanner = getRequiredElement<HTMLParagraphElement>('quick-status');
const destListEl = getRequiredElement<HTMLUListElement>('destinations-list');
const historyListEl = getRequiredElement<HTMLUListElement>('history-list');
const openOptionsBtn = getRequiredElement<HTMLButtonElement>('open-options-btn');
const clearHistoryBtn = getRequiredElement<HTMLButtonElement>('clear-history-btn');

function formatTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleString('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function showStatus(text: string, isError = false): void {
  statusBanner.hidden = false;
  statusBanner.textContent = text;
  statusBanner.className = `status-banner ${isError ? 'is-error' : 'is-success'}`;
}

function syncInputAria(el: HTMLInputElement): void {
  const isInvalid = !el.validity.valid;
  el.classList.toggle('user-invalid-fallback', isInvalid);
  el.setAttribute('aria-invalid', isInvalid ? 'true' : 'false');
  if (isInvalid && el.dataset.error) {
    el.setAttribute('aria-describedby', el.dataset.error);
  } else {
    el.removeAttribute('aria-describedby');
  }
}

async function populateActiveTabUrl(): Promise<void> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url && /^https?:\/\//i.test(tab.url)) {
      urlInput.value = tab.url;
    }
  } catch {
    // activeTab が適用外（chrome:// 等）の場合は空欄のまま手入力可能
  }
}

function renderDestinations(destinations: Destination[]): void {
  destSelect.replaceChildren();
  destListEl.replaceChildren();

  const enabled = destinations.filter((d) => d.enabled);
  if (enabled.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '有効な送信先がありません';
    destSelect.append(opt);
    destSelect.disabled = true;
    sendBtn.disabled = true;
  } else {
    destSelect.disabled = false;
    sendBtn.disabled = false;
    for (const dest of enabled) {
      const opt = document.createElement('option');
      opt.value = dest.id;
      opt.textContent = dest.name;
      destSelect.append(opt);
    }
  }

  if (destinations.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty-note';
    li.textContent = '「設定・追加」からGoogleフォームやWebhookを登録してください。';
    destListEl.append(li);
    return;
  }

  for (const dest of destinations) {
    const li = document.createElement('li');
    li.className = 'dest-item';

    const info = document.createElement('div');
    info.className = 'dest-info';

    const name = document.createElement('div');
    name.className = 'dest-name';
    name.textContent = dest.name;

    const meta = document.createElement('div');
    meta.className = 'dest-meta';

    const badge = document.createElement('span');
    badge.className = `type-badge ${dest.type === 'webhook' ? 'is-webhook' : ''}`;
    badge.textContent = dest.type === 'google_form' ? 'Google Form' : 'Webhook';

    const fieldInfo = document.createElement('span');
    fieldInfo.textContent =
      dest.type === 'google_form'
        ? dest.urlFieldLabel
          ? `${dest.urlFieldLabel} (${dest.urlFieldKey})`
          : dest.urlFieldKey
        : `JSON key: "${dest.urlFieldKey || 'url'}"`;

    meta.append(badge, fieldInfo);
    info.append(name, meta);

    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = Boolean(dest.enabled);
    toggle.setAttribute('aria-label', `${dest.name} を右クリックメニューで有効にする`);
    toggle.addEventListener('change', async () => {
      const latest = await getDestinations();
      const updated = latest.map((item) =>
        item.id === dest.id ? { ...item, enabled: toggle.checked } : item
      );
      await saveDestinations(updated);
      renderDestinations(updated);
    });

    li.append(info, toggle);
    destListEl.append(li);
  }
}

function renderHistory(history: HistoryRecord[]): void {
  historyListEl.replaceChildren();
  const recent = history.slice(0, 5);

  if (recent.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty-note';
    li.textContent = 'まだ送信履歴はありません。';
    historyListEl.append(li);
    return;
  }

  for (const item of recent) {
    const li = document.createElement('li');
    li.className = 'history-item';

    const top = document.createElement('div');
    top.className = 'history-top';

    const badge = document.createElement('span');
    badge.className = `history-badge ${item.ok ? 'is-ok' : 'is-ng'}`;
    badge.textContent = `${item.ok ? '✓ 送信済' : '✕ 失敗'} → ${item.destinationName}`;

    const time = document.createElement('span');
    time.className = 'history-time';
    time.textContent = formatTime(item.timestamp);

    top.append(badge, time);

    const link = document.createElement('a');
    link.className = 'history-url';
    link.href = item.targetUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = item.targetUrl;

    li.append(top, link);

    if (!item.ok && item.errorMessage) {
      const err = document.createElement('div');
      err.className = 'history-err';
      err.textContent = item.errorMessage;
      li.append(err);
    }

    historyListEl.append(li);
  }
}

openOptionsBtn.addEventListener('click', async () => {
  await chrome.runtime.openOptionsPage();
});

clearHistoryBtn.addEventListener('click', async () => {
  await clearHistory();
  renderHistory([]);
});

urlInput.addEventListener('blur', () => {
  if (urlInput.value) syncInputAria(urlInput);
});

urlInput.addEventListener('input', () => {
  if (urlInput.getAttribute('aria-invalid') === 'true') {
    syncInputAria(urlInput);
  }
});

shareForm.addEventListener('submit', async (e: SubmitEvent) => {
  e.preventDefault();
  syncInputAria(urlInput);
  if (!urlInput.validity.valid) {
    urlInput.focus();
    return;
  }

  const destinationId = destSelect.value;
  if (!destinationId) return;

  sendBtn.disabled = true;
  sendBtn.textContent = '送信中...';
  statusBanner.hidden = true;

  try {
    const response = await chrome.runtime.sendMessage<RuntimeMessage, ShareUrlResponse>({
      type: 'SHARE_URL',
      destinationId,
      url: urlInput.value.trim()
    });

    if (!response?.ok) {
      throw new Error(response?.error || '送信に失敗しました。');
    }

    showStatus(`「${response.result.destinationName}」へ送信しました！`, false);
    renderHistory(await getHistory());
  } catch (err) {
    showStatus(err instanceof Error ? err.message : String(err), true);
    renderHistory(await getHistory());
  } finally {
    sendBtn.disabled = false;
    sendBtn.textContent = '送信';
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes[STORAGE_KEYS.DESTINATIONS]) {
    void getDestinations().then(renderDestinations);
  }
  if (changes[STORAGE_KEYS.HISTORY]) {
    void getHistory().then(renderHistory);
  }
});

document.addEventListener('DOMContentLoaded', async () => {
  const [destinations, history] = await Promise.all([
    getDestinations(),
    getHistory(),
    populateActiveTabUrl()
  ]);
  renderDestinations(destinations);
  renderHistory(history);
});
