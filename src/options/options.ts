import type { Destination, DestinationType, DetectedFormField, ExtraField } from '../shared/types.ts';
import {
  getDestinations,
  saveDestinations,
  getPreferences,
  savePreferences
} from '../shared/storage.ts';
import { fetchAndAnalyzeGoogleForm } from '../shared/google-form-parser.ts';

function getRequiredElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Required element #${id} was not found.`);
  }
  return el as T;
}

const savedListEl = getRequiredElement<HTMLUListElement>('saved-destinations');
const newGformBtn = getRequiredElement<HTMLButtonElement>('new-gform-btn');
const newWebhookBtn = getRequiredElement<HTMLButtonElement>('new-webhook-btn');

const prefPageContext = getRequiredElement<HTMLInputElement>('pref-page-context');
const prefNotifications = getRequiredElement<HTMLInputElement>('pref-notifications');
const prefStripTracking = getRequiredElement<HTMLInputElement>('pref-strip-tracking');
const prefsSavedMsg = getRequiredElement<HTMLParagraphElement>('prefs-saved-msg');

const formEl = getRequiredElement<HTMLFormElement>('destination-form');
const editorHeading = getRequiredElement<HTMLHeadingElement>('editor-heading');
const destIdInput = getRequiredElement<HTMLInputElement>('dest-id');
const destTypeSelect = getRequiredElement<HTMLSelectElement>('dest-type');
const gformAnalyzerBox = getRequiredElement<HTMLDivElement>('gform-analyzer-box');
const gformViewformInput = getRequiredElement<HTMLInputElement>('gform-viewform-url');
const analyzeBtn = getRequiredElement<HTMLButtonElement>('analyze-gform-btn');
const analyzeResultEl = getRequiredElement<HTMLDivElement>('analyze-result');
const detectedFieldsBox = getRequiredElement<HTMLDivElement>('detected-fields-box');
const detectedFieldSelect = getRequiredElement<HTMLSelectElement>('detected-field-select');

const destNameInput = getRequiredElement<HTMLInputElement>('dest-name');
const destEndpointInput = getRequiredElement<HTMLInputElement>('dest-endpoint');
const destEndpointLabel = getRequiredElement<HTMLLabelElement>('dest-endpoint-label');
const destFieldKeyInput = getRequiredElement<HTMLInputElement>('dest-field-key');
const destFieldKeyLabel = getRequiredElement<HTMLLabelElement>('dest-field-key-label');
const destFieldLabelInput = getRequiredElement<HTMLInputElement>('dest-field-label');

const extraFieldsContainer = getRequiredElement<HTMLDivElement>('extra-fields-container');
const addExtraFieldBtn = getRequiredElement<HTMLButtonElement>('add-extra-field-btn');
const resetEditorBtn = getRequiredElement<HTMLButtonElement>('reset-editor-btn');
const editorFeedbackEl = getRequiredElement<HTMLDivElement>('editor-feedback');

let currentDetectedFields: DetectedFormField[] = [];

function showFeedback(el: HTMLElement, message: string, isError = false): void {
  el.hidden = false;
  el.textContent = message;
  el.className = `${el === prefsSavedMsg ? 'inline-feedback' : 'analyze-status'} ${
    isError ? 'is-err' : 'is-ok'
  }`;
}

function syncFieldAria(input: HTMLInputElement): void {
  if (!input.checkValidity) return;
  const invalid = !input.validity.valid;
  input.classList.toggle('user-invalid-fallback', invalid);
  input.setAttribute('aria-invalid', invalid ? 'true' : 'false');

  const errorId = input.dataset.error;
  if (!errorId) return;
  const currentIds = (input.getAttribute('aria-describedby') || '')
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (invalid) currentIds.push(errorId);
  if (currentIds.length > 0) {
    input.setAttribute('aria-describedby', currentIds.join(' '));
  } else {
    input.removeAttribute('aria-describedby');
  }
}

function clearValidationStates(): void {
  for (const el of formEl.querySelectorAll<HTMLInputElement>('input[data-error]')) {
    el.classList.remove('user-invalid-fallback');
    el.setAttribute('aria-invalid', 'false');
    const errorId = el.dataset.error;
    const cleaned = (el.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (cleaned.length > 0) {
      el.setAttribute('aria-describedby', cleaned.join(' '));
    } else {
      el.removeAttribute('aria-describedby');
    }
  }
}

function updateTypeSpecificUi(): void {
  const isGoogleForm = destTypeSelect.value === 'google_form';
  gformAnalyzerBox.hidden = !isGoogleForm;

  if (isGoogleForm) {
    destEndpointLabel.textContent = 'POST送信先エンドポイントURL (formResponse)';
    destEndpointInput.placeholder = 'https://docs.google.com/forms/d/e/.../formResponse';
    destFieldKeyLabel.textContent = 'URLを格納するフィールドID (entry.xxxxx)';
    destFieldKeyInput.placeholder = 'entry.123456789';
  } else {
    destEndpointLabel.textContent = 'Webhook URL (Slack ワークフロー / Incoming Webhook 等)';
    destEndpointInput.placeholder = 'https://hooks.slack.com/triggers/...';
    destFieldKeyLabel.textContent = 'URLを格納するJSONキー名';
    destFieldKeyInput.placeholder = 'url （Incoming Webhookの場合は text）';
    if (!destIdInput.value && !destFieldKeyInput.value) {
      destFieldKeyInput.value = 'url';
    }
  }
}

function addExtraFieldRow(key = '', value = ''): void {
  const row = document.createElement('div');
  row.className = 'extra-row';

  const keyInput = document.createElement('input');
  keyInput.type = 'text';
  keyInput.placeholder =
    destTypeSelect.value === 'google_form' ? 'entry.987654321' : 'channel / source 等';
  keyInput.value = key;
  keyInput.className = 'extra-key';

  const valInput = document.createElement('input');
  valInput.type = 'text';
  valInput.placeholder = '固定値（{{url}} 使用可）';
  valInput.value = value;
  valInput.className = 'extra-val';

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'danger-btn';
  removeBtn.textContent = '削除';
  removeBtn.addEventListener('click', () => row.remove());

  row.append(keyInput, valInput, removeBtn);
  extraFieldsContainer.append(row);
}

function collectExtraFields(): ExtraField[] {
  const rows = extraFieldsContainer.querySelectorAll('.extra-row');
  const result: ExtraField[] = [];
  for (const row of rows) {
    const keyInput = row.querySelector<HTMLInputElement>('.extra-key');
    const valInput = row.querySelector<HTMLInputElement>('.extra-val');
    const key = keyInput?.value.trim() || '';
    const value = valInput?.value ?? '';
    if (key) {
      result.push({ key, value });
    }
  }
  return result;
}

function resetEditor(type: DestinationType = 'google_form'): void {
  formEl.reset();
  clearValidationStates();
  destIdInput.value = '';
  destTypeSelect.value = type;
  destFieldLabelInput.value = '';
  gformViewformInput.value = '';
  analyzeResultEl.hidden = true;
  detectedFieldsBox.hidden = true;
  editorFeedbackEl.hidden = true;
  currentDetectedFields = [];
  extraFieldsContainer.replaceChildren();
  editorHeading.textContent =
    type === 'google_form' ? '新しいGoogleフォームを追加' : '新しいSlack / Webhookを追加';
  updateTypeSpecificUi();
  void renderSavedDestinations();
}

async function loadDestinationIntoEditor(dest: Destination): Promise<void> {
  clearValidationStates();
  destIdInput.value = dest.id;
  destTypeSelect.value = dest.type;
  destNameInput.value = dest.name;
  destEndpointInput.value = dest.endpointUrl;
  destFieldKeyInput.value = dest.urlFieldKey;
  destFieldLabelInput.value = dest.urlFieldLabel || '';
  gformViewformInput.value = dest.viewformUrl || '';
  analyzeResultEl.hidden = true;
  detectedFieldsBox.hidden = true;
  editorFeedbackEl.hidden = true;
  extraFieldsContainer.replaceChildren();

  if (Array.isArray(dest.extraFields)) {
    for (const f of dest.extraFields) {
      addExtraFieldRow(f.key, f.value);
    }
  }

  editorHeading.textContent = `「${dest.name}」を編集中`;
  updateTypeSpecificUi();
  await renderSavedDestinations();
}

async function renderSavedDestinations(): Promise<void> {
  const destinations = await getDestinations();
  const editingId = destIdInput.value;
  savedListEl.replaceChildren();

  if (destinations.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'hint';
    empty.textContent = '送信先がまだ登録されていません。右側のフォームから追加してください。';
    savedListEl.append(empty);
    return;
  }

  for (const dest of destinations) {
    const li = document.createElement('li');
    li.className = `saved-card ${dest.id === editingId ? 'is-editing' : ''}`;

    const top = document.createElement('div');
    top.className = 'saved-top';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'saved-title-group';

    const badge = document.createElement('span');
    badge.className = `badge ${dest.type === 'webhook' ? 'is-webhook' : ''}`;
    badge.textContent = dest.type === 'google_form' ? 'Google Form' : 'Webhook';

    const nameEl = document.createElement('span');
    nameEl.className = 'saved-name';
    nameEl.textContent = dest.name;

    titleGroup.append(badge, nameEl);

    const enabledLabel = document.createElement('label');
    enabledLabel.className = 'hint';
    enabledLabel.style.margin = '0';
    enabledLabel.style.display = 'flex';
    enabledLabel.style.alignItems = 'center';
    enabledLabel.style.gap = '4px';

    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = Boolean(dest.enabled);
    toggle.addEventListener('change', async () => {
      const latest = await getDestinations();
      const updated = latest.map((d) =>
        d.id === dest.id ? { ...d, enabled: toggle.checked } : d
      );
      await saveDestinations(updated);
      await renderSavedDestinations();
    });
    enabledLabel.append(toggle, document.createTextNode('有効'));

    top.append(titleGroup, enabledLabel);

    const details = document.createElement('div');
    details.className = 'saved-details';
    const fieldDesc =
      dest.type === 'google_form'
        ? `送信フィールド: ${dest.urlFieldLabel ? `${dest.urlFieldLabel} (${dest.urlFieldKey})` : dest.urlFieldKey}`
        : `JSONキー: "${dest.urlFieldKey || 'url'}"`;
    details.textContent = `${fieldDesc} ／ POST先: ${dest.endpointUrl}`;

    const actions = document.createElement('div');
    actions.className = 'saved-actions';

    const actionBtns = document.createElement('div');
    actionBtns.className = 'action-btns';

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'ghost-btn';
    editBtn.textContent = '編集';
    editBtn.addEventListener('click', () => void loadDestinationIntoEditor(dest));

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'danger-btn';
    deleteBtn.textContent = '削除';
    deleteBtn.addEventListener('click', async () => {
      const latest = await getDestinations();
      const filtered = latest.filter((d) => d.id !== dest.id);
      await saveDestinations(filtered);
      if (destIdInput.value === dest.id) {
        resetEditor('google_form');
      } else {
        await renderSavedDestinations();
      }
    });

    actionBtns.append(editBtn, deleteBtn);
    actions.append(actionBtns);

    li.append(top, details, actions);
    savedListEl.append(li);
  }
}

/**
 * 独自ドメインのWebhookを保存する際に optional_host_permissions をリクエストする
 */
async function ensureHostPermissionForEndpoint(endpointUrl: string): Promise<boolean> {
  const parsed = new URL(endpointUrl);
  const originPattern = `${parsed.origin}/*`;

  const alreadyGranted = await chrome.permissions.contains({
    origins: [originPattern]
  });
  if (alreadyGranted) return true;

  return await chrome.permissions.request({
    origins: [originPattern]
  });
}

// --- イベントハンドラ ---

destTypeSelect.addEventListener('change', () => {
  updateTypeSpecificUi();
});

newGformBtn.addEventListener('click', () => resetEditor('google_form'));
newWebhookBtn.addEventListener('click', () => resetEditor('webhook'));
resetEditorBtn.addEventListener('click', () =>
  resetEditor(destTypeSelect.value as DestinationType)
);
addExtraFieldBtn.addEventListener('click', () => addExtraFieldRow());

analyzeBtn.addEventListener('click', async () => {
  const rawUrl = gformViewformInput.value.trim();
  if (!rawUrl) {
    showFeedback(analyzeResultEl, '解析するGoogleフォームのURLを入力してください。', true);
    gformViewformInput.focus();
    return;
  }

  analyzeBtn.disabled = true;
  analyzeBtn.textContent = '解析中...';
  analyzeResultEl.hidden = true;

  try {
    const analyzed = await fetchAndAnalyzeGoogleForm(rawUrl);
    currentDetectedFields = analyzed.fields;

    if (!destNameInput.value.trim() && analyzed.title) {
      destNameInput.value = analyzed.title;
    }
    gformViewformInput.value = analyzed.viewformUrl;
    destEndpointInput.value = analyzed.formResponseUrl;

    detectedFieldSelect.replaceChildren();
    for (const field of analyzed.fields) {
      const opt = document.createElement('option');
      opt.value = field.entryKey;
      const reqText = field.required ? ' [必須]' : '';
      opt.textContent = `${field.label} (${field.entryKey})${reqText} — ${field.typeName}`;
      if (field.entryKey === analyzed.recommendedUrlEntryKey) {
        opt.selected = true;
      }
      detectedFieldSelect.append(opt);
    }

    const selectedField =
      analyzed.fields.find((f) => f.entryKey === analyzed.recommendedUrlEntryKey) ||
      analyzed.fields[0];
    destFieldKeyInput.value = selectedField.entryKey;
    destFieldLabelInput.value = selectedField.label;

    detectedFieldsBox.hidden = false;
    clearValidationStates();
    showFeedback(
      analyzeResultEl,
      `解析成功: 「${analyzed.title || '無題のフォーム'}」から ${analyzed.fields.length} 件の項目を検出しました。`,
      false
    );
  } catch (err) {
    showFeedback(analyzeResultEl, err instanceof Error ? err.message : String(err), true);
  } finally {
    analyzeBtn.disabled = false;
    analyzeBtn.textContent = 'フォーム構造を解析';
  }
});

detectedFieldSelect.addEventListener('change', () => {
  const chosen = currentDetectedFields.find((f) => f.entryKey === detectedFieldSelect.value);
  if (chosen) {
    destFieldKeyInput.value = chosen.entryKey;
    destFieldLabelInput.value = chosen.label;
    syncFieldAria(destFieldKeyInput);
  }
});

for (const input of [destNameInput, destEndpointInput, destFieldKeyInput]) {
  input.addEventListener('blur', () => {
    if (input.value) syncFieldAria(input);
  });
  input.addEventListener('input', () => {
    if (input.getAttribute('aria-invalid') === 'true') {
      syncFieldAria(input);
    }
  });
}

formEl.addEventListener('submit', async (e: SubmitEvent) => {
  e.preventDefault();

  const requiredInputs = [destNameInput, destEndpointInput, destFieldKeyInput];
  for (const input of requiredInputs) {
    syncFieldAria(input);
  }
  const firstInvalid = requiredInputs.find((el) => !el.validity.valid);
  if (firstInvalid) {
    firstInvalid.focus();
    return;
  }

  const endpointUrl = destEndpointInput.value.trim();
  try {
    const granted = await ensureHostPermissionForEndpoint(endpointUrl);
    if (!granted) {
      showFeedback(
        editorFeedbackEl,
        '送信先ドメインへの通信権限が許可されなかったため保存を中断しました。',
        true
      );
      return;
    }
  } catch (err) {
    showFeedback(
      editorFeedbackEl,
      `エンドポイントURLの確認に失敗しました: ${err instanceof Error ? err.message : String(err)}`,
      true
    );
    return;
  }

  const destinations = await getDestinations();
  const existingId = destIdInput.value;
  const existingItem = destinations.find((d) => d.id === existingId);
  const destType = destTypeSelect.value as DestinationType;

  const record: Destination = {
    id: existingId || crypto.randomUUID(),
    name: destNameInput.value.trim(),
    type: destType,
    enabled: existingItem ? existingItem.enabled : true,
    viewformUrl: destType === 'google_form' ? gformViewformInput.value.trim() : '',
    endpointUrl,
    urlFieldKey: destFieldKeyInput.value.trim(),
    urlFieldLabel: destType === 'google_form' ? destFieldLabelInput.value.trim() : '',
    extraFields: collectExtraFields()
  };

  const updated = existingItem
    ? destinations.map((d) => (d.id === existingId ? record : d))
    : [...destinations, record];

  await saveDestinations(updated);
  destIdInput.value = record.id;
  editorHeading.textContent = `「${record.name}」を編集中`;
  await renderSavedDestinations();
  showFeedback(
    editorFeedbackEl,
    `「${record.name}」を保存しました！リンクの右クリックメニューからすぐに送信できます。`,
    false
  );
});

async function handlePreferenceChange(): Promise<void> {
  await savePreferences({
    enablePageContext: prefPageContext.checked,
    showNotifications: prefNotifications.checked,
    stripTrackingParams: prefStripTracking.checked
  });
  showFeedback(prefsSavedMsg, '動作設定を保存しました。', false);
}

prefPageContext.addEventListener('change', () => void handlePreferenceChange());
prefNotifications.addEventListener('change', () => void handlePreferenceChange());
prefStripTracking.addEventListener('change', () => void handlePreferenceChange());

document.addEventListener('DOMContentLoaded', async () => {
  const [destinations, prefs] = await Promise.all([getDestinations(), getPreferences()]);

  prefPageContext.checked = Boolean(prefs.enablePageContext);
  prefNotifications.checked = Boolean(prefs.showNotifications);
  prefStripTracking.checked = Boolean(prefs.stripTrackingParams);

  await renderSavedDestinations();
  if (destinations.length > 0) {
    await loadDestinationIntoEditor(destinations[0]);
  } else {
    updateTypeSpecificUi();
  }
});
