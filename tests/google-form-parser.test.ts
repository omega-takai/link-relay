import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeGoogleFormUrls,
  extractBalancedJsonArray,
  parseGoogleFormHtml,
  fetchAndAnalyzeGoogleForm
} from '../src/shared/google-form-parser.ts';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function buildMockGoogleFormHtml({
  actionUrl = 'https://docs.google.com/forms/d/e/1FAIpQLTestId/formResponse',
  title = 'AIニュース共有フォーム',
  description = '気になった記事を共有してください',
  collectEmail = false,
  items = [
    [101, 'カテゴリ', '', 2, [[111111, [['LLM'], ['画像生成']], 1]]],
    [102, '記事のリンク', 'URLを貼り付け', 0, [[222222, null, 1]]],
    [103, 'ひとことコメント', '', 1, [[333333, null, 0]]]
  ]
}: {
  actionUrl?: string;
  title?: string;
  description?: string;
  collectEmail?: boolean;
  items?: unknown[];
} = {}): string {
  const payload = [null, [description, items, null, null, null, null, null, null, title]];
  return `<!DOCTYPE html>
<html>
<body>
  <form action="${actionUrl}" method="POST">
    ${collectEmail ? '<input type="email" name="emailAddress">' : ''}
    <input type="hidden" name="fvv" value="1">
  </form>
  <script>var FB_PUBLIC_LOAD_DATA_ = ${JSON.stringify(payload)};</script>
</body>
</html>`;
}

describe('google-form-parser: normalizeGoogleFormUrls', () => {
  it('通常の viewform URL から viewformUrl と formResponseUrl を正規化する', () => {
    const res = normalizeGoogleFormUrls(
      'https://docs.google.com/forms/d/e/1FAIpQLSampleDummyFormId/viewform?usp=sf_link'
    );
    assert.equal(res.baseUrl, 'https://docs.google.com/forms/d/e/1FAIpQLSampleDummyFormId');
    assert.equal(res.viewformUrl, 'https://docs.google.com/forms/d/e/1FAIpQLSampleDummyFormId/viewform');
    assert.equal(
      res.formResponseUrl,
      'https://docs.google.com/forms/d/e/1FAIpQLSampleDummyFormId/formResponse'
    );
    assert.deepEqual(res.prefilledEntries, []);
  });

  it('/u/1/ 付きURLや事前入力パラメータ（entry.xxxxx）を正しく正規化・抽出する', () => {
    const res = normalizeGoogleFormUrls(
      'https://docs.google.com/forms/u/2/d/e/1FAIpQLSample/viewform?usp=pp_url&entry.987654=https://example.com&foo=bar'
    );
    assert.equal(res.viewformUrl, 'https://docs.google.com/forms/d/e/1FAIpQLSample/viewform');
    assert.equal(res.formResponseUrl, 'https://docs.google.com/forms/d/e/1FAIpQLSample/formResponse');
    assert.deepEqual(res.prefilledEntries, [{ key: 'entry.987654', value: 'https://example.com' }]);
  });

  it('不正なURLや Googleフォーム以外のドメインでエラーを投げる', () => {
    assert.throws(() => normalizeGoogleFormUrls('not-a-url'), /有効なURL形式/);
    assert.throws(
      () => normalizeGoogleFormUrls('https://example.com/forms/d/e/123/viewform'),
      /GoogleフォームのURL/
    );
    assert.throws(
      () => normalizeGoogleFormUrls('https://docs.google.com/spreadsheets/d/123'),
      /IDをURLから認識できません/
    );
  });
});

describe('google-form-parser: extractBalancedJsonArray', () => {
  it('文字列リテラル内の ]; やエスケープされた引用符に惑わされず配列全体を抽出する', () => {
    const html = `
      <script>
        var FB_PUBLIC_LOAD_DATA_ = [null, ["説明文に ]; や \\"[ダミー]\\" を含む", [[1, "質問[1]"]]]];
        var NEXT_VAR = 123;
      </script>
    `;
    const extracted = extractBalancedJsonArray(html);
    assert.ok(extracted);
    const parsed = JSON.parse(extracted) as unknown[][];
    assert.equal(parsed[1][0], '説明文に ]; や "[ダミー]" を含む');
    assert.equal((parsed[1][1] as unknown[][])[0][1], '質問[1]');
  });

  it('マーカーが存在しない場合や括弧が閉じていない場合は null を返す', () => {
    assert.equal(extractBalancedJsonArray('<html></html>'), null);
    assert.equal(extractBalancedJsonArray('var FB_PUBLIC_LOAD_DATA_ = [1, [2, 3];'), null);
  });
});

describe('google-form-parser: parseGoogleFormHtml', () => {
  it('質問項目・必須フラグ・選択肢・URL推奨フィールドを正しく抽出する', () => {
    const html = buildMockGoogleFormHtml({
      actionUrl: 'https://docs.google.com/forms/d/e/1FAIpQLTestId/formResponse?hl=ja&amp;pli=1',
      collectEmail: true
    });
    const result = parseGoogleFormHtml(html, 'https://fallback/formResponse');

    assert.equal(result.title, 'AIニュース共有フォーム');
    assert.equal(result.description, '気になった記事を共有してください');
    assert.equal(
      result.formResponseUrl,
      'https://docs.google.com/forms/d/e/1FAIpQLTestId/formResponse?hl=ja&pli=1'
    );
    assert.equal(result.fields.length, 4);
    assert.equal(result.fields[0].entryKey, 'emailAddress');
    assert.equal(result.fields[1].entryKey, 'entry.111111');
    assert.deepEqual(result.fields[1].options, ['LLM', '画像生成']);
    assert.equal(result.fields[1].required, true);
    // 「リンク」「URL」キーワードを含む entry.222222 が推奨されること
    assert.equal(result.recommendedUrlEntryKey, 'entry.222222');
  });

  it('FB_PUBLIC_LOAD_DATA_ が存在しないHTMLではエラーを投げる', () => {
    assert.throws(
      () => parseGoogleFormHtml('<html><body>Login required</body></html>', 'https://fallback'),
      /FB_PUBLIC_LOAD_DATA_/
    );
  });
});

describe('google-form-parser: fetchAndAnalyzeGoogleForm', () => {
  it('credentials: omit でフォームを取得し、事前入力URLの entry キーがあれば優先推奨する', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedInit = init;
      return {
        ok: true,
        status: 200,
        url: 'https://docs.google.com/forms/d/e/1FAIpQLTestId/viewform',
        async text() {
          return buildMockGoogleFormHtml();
        }
      };
    }) as unknown as typeof fetch;

    const analyzed = await fetchAndAnalyzeGoogleForm(
      'https://docs.google.com/forms/d/e/1FAIpQLTestId/viewform?entry.333333=prefilled'
    );

    assert.equal(capturedUrl, 'https://docs.google.com/forms/d/e/1FAIpQLTestId/viewform');
    assert.equal(capturedInit?.credentials, 'omit');
    assert.equal(analyzed.recommendedUrlEntryKey, 'entry.333333');
  });

  it('accounts.google.com にリダイレクトされた場合はログイン必須エラーを投げる', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      url: 'https://accounts.google.com/ServiceLogin?continue=...',
      async text() {
        return '';
      }
    })) as unknown as typeof fetch;

    await assert.rejects(
      () => fetchAndAnalyzeGoogleForm('https://docs.google.com/forms/d/e/1FAIpQLPrivate/viewform'),
      /ログインが必要/
    );
  });
});
