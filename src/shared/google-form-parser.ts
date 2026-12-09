/**
 * GoogleフォームのURL正規化および FB_PUBLIC_LOAD_DATA_ スキーマ解析ユーティリティ
 * CSP準拠: eval() を一切使用せず JSON.parse() のみで解析します。
 */

import type {
  AnalyzedGoogleForm,
  DetectedFormField,
  NormalizedGoogleFormUrls,
  ParsedGoogleForm,
  PrefilledEntry
} from './types.ts';

const QUESTION_TYPE_LABELS: Record<number, string> = {
  0: '記述式（短文）',
  1: '段落（長文）',
  2: 'ラジオボタン',
  3: 'プルダウン',
  4: 'チェックボックス',
  5: '均等目盛',
  7: 'グリッド',
  9: '日付',
  10: '時刻'
};

/**
 * Googleフォームの viewform / formResponse / 事前入力URL から正規化URLを生成する
 */
export function normalizeGoogleFormUrls(rawUrl: string): NormalizedGoogleFormUrls {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('有効なURL形式で入力してください。');
  }

  if (parsed.hostname !== 'docs.google.com') {
    throw new Error('GoogleフォームのURL（https://docs.google.com/forms/...）を入力してください。');
  }

  const match = parsed.pathname.match(/^(\/forms\/(?:u\/\d+\/)?d\/(?:e\/)?[A-Za-z0-9_-]+)/);
  if (!match) {
    throw new Error('GoogleフォームのIDをURLから認識できませんでした。');
  }

  const basePath = match[1].replace(/\/forms\/u\/\d+\//, '/forms/');
  const baseUrl = `https://docs.google.com${basePath}`;

  const prefilledEntries: PrefilledEntry[] = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    if (/^entry\.\d+$/.test(key)) {
      prefilledEntries.push({ key, value });
    }
  }

  return {
    baseUrl,
    viewformUrl: `${baseUrl}/viewform`,
    formResponseUrl: `${baseUrl}/formResponse`,
    prefilledEntries
  };
}

/**
 * HTML内の `FB_PUBLIC_LOAD_DATA_ = [...];` からバランスされたJSON配列リテラルを安全に抽出する
 */
export function extractBalancedJsonArray(
  html: string,
  marker = 'FB_PUBLIC_LOAD_DATA_'
): string | null {
  const markerIndex = html.indexOf(marker);
  if (markerIndex === -1) return null;

  const eqIndex = html.indexOf('=', markerIndex + marker.length);
  if (eqIndex === -1) return null;

  const startIndex = html.indexOf('[', eqIndex);
  if (startIndex === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIndex; i < html.length; i++) {
    const ch = html[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        return html.slice(startIndex, i + 1);
      }
    }
  }

  return null;
}

/**
 * GoogleフォームのHTML文字列を解析し、フォーム情報と entry.<ID> 一覧を返す
 */
export function parseGoogleFormHtml(
  html: string,
  fallbackFormResponseUrl: string
): ParsedGoogleForm {
  const actionMatch = html.match(/<form[^>]+action="([^"]*\/formResponse[^"]*)"/i);
  const formResponseUrl = actionMatch
    ? actionMatch[1].replace(/&amp;/g, '&')
    : fallbackFormResponseUrl;

  const rawJson = extractBalancedJsonArray(html, 'FB_PUBLIC_LOAD_DATA_');
  if (!rawJson) {
    throw new Error(
      'フォーム構造（FB_PUBLIC_LOAD_DATA_）を取得できませんでした。ログイン必須フォームではないか確認してください。'
    );
  }

  let data: unknown;
  try {
    data = JSON.parse(rawJson) as unknown;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`フォームスキーマのJSON解析に失敗しました: ${msg}`);
  }

  const formMeta = Array.isArray(data) && Array.isArray(data[1]) ? (data[1] as unknown[]) : undefined;
  const title = typeof formMeta?.[8] === 'string' ? formMeta[8] : '';
  const description = typeof formMeta?.[0] === 'string' ? formMeta[0] : '';
  const items: unknown[] = Array.isArray(formMeta?.[1]) ? (formMeta[1] as unknown[]) : [];

  const fields: DetectedFormField[] = [];

  // 「回答者からの入力」形式でメールアドレス収集が有効な場合
  if (/name="emailAddress"/i.test(html)) {
    fields.push({
      entryKey: 'emailAddress',
      label: 'メールアドレス（フォーム収集）',
      description: '',
      typeCode: -1,
      typeName: 'メールアドレス',
      required: true,
      options: []
    });
  }

  for (const item of items) {
    if (!Array.isArray(item)) continue;
    const itemLabel = typeof item[1] === 'string' ? item[1] : '';
    const itemDescription = typeof item[2] === 'string' ? item[2] : '';
    const typeCode = typeof item[3] === 'number' ? item[3] : -1;
    const inputs = item[4] as unknown;

    if (!Array.isArray(inputs)) continue;

    for (const input of inputs) {
      if (!Array.isArray(input) || input[0] == null) continue;

      const entryKey = `entry.${String(input[0])}`;
      const rowMeta = input[3] as unknown;
      const rowLabel =
        Array.isArray(rowMeta) && typeof rowMeta[0] === 'string' && rowMeta[0]
          ? `${itemLabel} (${rowMeta[0]})`
          : itemLabel;
      const required = input[2] === 1;
      const rawOptions = input[1] as unknown;
      const options = Array.isArray(rawOptions)
        ? rawOptions
            .map((opt) => (Array.isArray(opt) && typeof opt[0] === 'string' ? opt[0] : ''))
            .filter((val) => val.length > 0)
        : [];

      fields.push({
        entryKey,
        label: rowLabel || entryKey,
        description: itemDescription,
        typeCode,
        typeName: QUESTION_TYPE_LABELS[typeCode] || `項目 (type:${typeCode})`,
        required,
        options
      });
    }
  }

  if (fields.length === 0) {
    throw new Error('送信可能な質問フィールド（entry.xxxxx）が見つかりませんでした。');
  }

  // URL格納用フィールドの推奨候補を推定
  const urlKeywordField = fields.find((f) =>
    /url|リンク|link|記事|ニュース/i.test(`${f.label} ${f.description}`)
  );
  const firstTextField = fields.find((f) => f.typeCode === 0 || f.typeCode === 1);
  const recommendedUrlEntryKey = (urlKeywordField || firstTextField || fields[0]).entryKey;

  return {
    title,
    description,
    formResponseUrl,
    fields,
    recommendedUrlEntryKey
  };
}

/**
 * Googleフォームの viewform を実際に取得してスキーマを自動解析する
 * credentials: 'omit' により「誰でも回答可能」な公開フォームかを同時に検証する
 */
export async function fetchAndAnalyzeGoogleForm(rawUrl: string): Promise<AnalyzedGoogleForm> {
  const { viewformUrl, formResponseUrl, prefilledEntries } = normalizeGoogleFormUrls(rawUrl);

  const response = await fetch(viewformUrl, {
    method: 'GET',
    credentials: 'omit',
    cache: 'no-store'
  });

  if (response.url.includes('accounts.google.com')) {
    throw new Error(
      'このGoogleフォームはログインが必要です。フォームの設定で「ログインが必要」をオフ（誰でも回答可能）にしてください。'
    );
  }

  if (!response.ok) {
    throw new Error(`フォームの取得に失敗しました (HTTP ${response.status})`);
  }

  const html = await response.text();
  const parsed = parseGoogleFormHtml(html, formResponseUrl);

  const prefilledKey = prefilledEntries[0]?.key;
  const matchedPrefilled =
    Boolean(prefilledKey) && parsed.fields.some((f) => f.entryKey === prefilledKey);

  return {
    ...parsed,
    viewformUrl,
    recommendedUrlEntryKey:
      matchedPrefilled && prefilledKey ? prefilledKey : parsed.recommendedUrlEntryKey
  };
}
