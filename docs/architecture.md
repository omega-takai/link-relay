# Link Relay アーキテクチャ設計書

本書では、Chrome / Chromium 系ブラウザ（Brave 等を含む）向け拡張機能 **Link Relay** の全体アーキテクチャ、モジュール構成、データモデル、および主要な処理フローについて説明します。

---

## 1. 設計思想（Design Philosophy）

Link Relay は、日々のブラウジング中に見つけた記事やリンクを「画面遷移ゼロ・最小クリック」で Googleフォーム や Slack / 汎用 JSON Webhook へ共有するために、以下の設計原則に基づいて構築されています。

1. **Manifest V3 完全準拠 ＆ バンドラレス TypeScript (ES Modules)**
   - ソースコードは `src/` 配下に strict モードの TypeScript（`tsconfig.json`）で記述し、TypeScript の `rewriteRelativeImportExtensions` を利用してバンドラに依存せずネイティブ ES Modules の `.js` 出力を `dist/` に生成します。
   - テスト（`tests/*.test.ts`）は Node.js 26 のネイティブ TypeScript 実行機能でトランスパイルなしに直接実行でき、拡張機能本体のランタイム依存パッケージはゼロ（開発ツールチェーンのみ `mise` + `pnpm` で固定）に保っています。
2. **ステートレスな Service Worker 設計**
   - Manifest V3 の Service Worker はアイドル時に随時サスペンド（終了）されるため、インメモリのグローバル状態を持たず、`chrome.storage.local` を唯一の信頼できる情報源（Single Source of Truth）として扱います。
   - バッジの自動消去には `setTimeout` ではなく `chrome.alarms` を使用し、並列イベント発火時のメニュー再構築競合には Web Locks API（`navigator.locks`）を用いて安全に直列化しています。
3. **セキュリティ・CSP準拠・最小権限**
   - 外部スクリプト実行や `eval()` を一切使用せず、Googleフォームの内部スキーマ（`FB_PUBLIC_LOAD_DATA_`）も字句走査によるバランス配列抽出＋`JSON.parse()` で安全に解析します。
   - 外部通信時はすべて `credentials: 'omit'` を指定し、ブラウザのセッション Cookie が外部へ送信されない設計としています。

---

## 2. システム全体構成（Component Architecture）

拡張機能は大きく **3つの実行コンテキスト（Background / Popup / Options）** と、それらから共通利用される **2つの共有モジュール（Shared）** で構成されています。

```mermaid
flowchart TB
    subgraph BrowserUI["ブラウザ UI コンテキスト"]
        CM["右クリックメニュー (Context Menus)"]
        Popup["Popup UI (src/popup/popup.html, popup.ts)"]
        Options["Options UI (src/options/options.html, options.ts)"]
    end

    subgraph Shared["共通モジュール (src/shared/)"]
        StorageMod["storage.ts (永続化・URL整形)"]
        ParserMod["google-form-parser.ts (フォーム構造解析)"]
    end

    subgraph Background["バックグラウンド (src/background/)"]
        SW["service-worker.ts (メニュー管理・POST送信・通知)"]
    end

    subgraph ChromeAPIs["Chrome Extension APIs"]
        LocalStore[("chrome.storage.local")]
        NotifAPI["chrome.notifications / action / alarms"]
        PermAPI["chrome.permissions"]
    end

    subgraph External["外部サービス"]
        GFormView["Google Forms (viewform HTML)"]
        GFormPost["Google Forms (formResponse POST)"]
        WebhookPost["Slack / JSON Webhook (POST)"]
    end

    CM -->|"contextMenus.onClicked"| SW
    Popup -->|"runtime.sendMessage (SHARE_URL)"| SW
    Popup --> StorageMod
    Options --> StorageMod
    Options --> ParserMod
    Options -->|"動的ドメイン権限要求"| PermAPI

    SW --> StorageMod
    SW -->|"メニュー再構築"| CM
    SW -->|"バッジ・通知・タイマー"| NotifAPI

    StorageMod <-->|"読み書き"| LocalStore
    LocalStore -.->|"storage.onChanged"| SW
    LocalStore -.->|"storage.onChanged"| Popup

    ParserMod -->|"GET (credentials: omit)"| GFormView
    SW -->|"POST (x-www-form-urlencoded)"| GFormPost
    SW -->|"POST (application/json)"| WebhookPost
```

### ディレクトリ・モジュール責務一覧

> 開発時は `src/**/*.ts` を編集し、`pnpm run build`（`scripts/build.ts`）によって `dist/` 配下へブラウザ読み込み用の `.js` および静的ファイル群が出力されます。

| パス | 実行コンテキスト | 主な責務 |
| :--- | :--- | :--- |
| `manifest.json` | 拡張機能定義 | Manifest V3 設定、権限（`permissions` / `host_permissions` / `optional_host_permissions`）定義 |
| `src/background/service-worker.ts` | Background SW | 右クリックメニューの動的生成、URLのバックグラウンド POST 送信、バッジ・デスクトップ通知制御 |
| `src/shared/types.ts` | 全コンテキスト共有 | 送信先・設定・履歴・フォーム解析結果・メッセージの共有 TypeScript 型定義 |
| `src/shared/storage.ts` | 全コンテキスト共有 | `chrome.storage.local` の CRUD 抽象化、初期データ投入、URL検証・トラッキングパラメータ除去 |
| `src/shared/google-form-parser.ts` | Options 共有 | Googleフォーム URL の正規化、`viewform` HTML からの `FB_PUBLIC_LOAD_DATA_` 抽出・質問項目解析 |
| `src/popup/popup.*` | Action Popup | 現在開いているタブURLの即時手動送信、送信先ごとの有効/無効トグル、直近5件の送信履歴表示 |
| `src/options/options.*` | Options Page | 送信先（Googleフォーム / Webhook）の追加・編集・削除、フォーム自動解析UI、全体動作設定 |
| `scripts/build.ts` | Build Script | `tsc -p tsconfig.build.json` による `dist/` 出力と `manifest.json` / `icons` / HTML / CSS のコピー |
| `tests/*.test.ts` | Node.js Test | `node:test`（Node 26 ネイティブ TS 実行）と Chrome API インメモリモックによる単体・結合テストスイート |

---

## 3. 主要な処理フロー（Core Workflows）

### 3.1 URL送信フロー（右クリック ＆ ポップアップ共通）

右クリックメニューからの送信と、ツールバーポップアップからの手動送信は、いずれも Service Worker 内の共通関数 `executeShareUrl()` に集約されます。

```mermaid
sequenceDiagram
    actor User as ユーザー
    participant UI as 右クリックメニュー / Popup
    participant SW as service-worker.ts
    participant Store as shared/storage.ts
    participant Ext as Google Form / Webhook
    participant Chrome as Action Badge / Notification

    alt 右クリックメニューから実行
        User->>UI: リンク（またはページ）を右クリックして送信先を選択
        UI->>SW: chrome.contextMenus.onClicked(info)
    else ポップアップから実行
        User->>UI: URLを確認・入力して「送信」をクリック
        UI->>SW: chrome.runtime.sendMessage({ type: "SHARE_URL" })
    end

    SW->>Store: getDestinations() & getPreferences()
    SW->>Store: cleanTargetUrl(rawUrl, stripTrackingParams)
    Note over SW,Store: HTTP/HTTPS検証 ＆ UTM等の追跡パラメータ除去（任意）

    SW->>Chrome: バッジを "..." (#4f46e5) に更新

    alt Googleフォーム (type === "google_form")
        SW->>Ext: POST /formResponse (x-www-form-urlencoded, fvv=1, pageHistory=0)
        Ext-->>SW: HTTP Response (HTML)
        Note over SW: ログイン要求リダイレクトや name="fvv" 残存（入力エラー）を検査
    else Webhook (type === "webhook")
        SW->>Ext: POST Webhook URL (application/json)
        Ext-->>SW: HTTP Response
    end

    alt 送信成功
        SW->>Store: appendHistory({ ok: true, ... })
        SW->>Chrome: バッジ "OK" (#188038) + 0.5分後に消去アラーム登録
        SW->>Chrome: デスクトップ通知「送信完了」（設定ON時）
    else 送信失敗
        SW->>Store: appendHistory({ ok: false, errorMessage, ... })
        SW->>Chrome: バッジ "ERR" (#d93025) + 0.5分後に消去アラーム登録
        SW->>Chrome: デスクトップ通知「送信失敗」（設定ON時）
    end
```

### 3.2 Googleフォーム自動解析・送信先保存フロー

設定画面（`options`）では、Googleフォームの公開URL（`.../viewform` や事前入力付きURL）を貼り付けるだけで、POST先エンドポイント（`.../formResponse`）と質問フィールドID（`entry.xxxxx`）を自動抽出します。また、独自ドメインの Webhook 保存時には動的にホスト権限を要求します。

```mermaid
sequenceDiagram
    actor User as ユーザー
    participant OptionsUI as options.ts
    participant Parser as google-form-parser.ts
    participant GForm as docs.google.com
    participant Perm as chrome.permissions
    participant Store as chrome.storage.local
    participant SW as service-worker.ts

    User->>OptionsUI: GoogleフォームURLを入力し「フォーム構造を解析」をクリック
    OptionsUI->>Parser: fetchAndAnalyzeGoogleForm(rawUrl)
    Parser->>Parser: normalizeGoogleFormUrls() で URL正規化 ＆ 事前入力 entry 抽出
    Parser->>GForm: GET /forms/.../viewform (credentials: "omit")
    GForm-->>Parser: HTML レスポンス
    Note over Parser: accounts.google.com リダイレクト時は「ログイン必須エラー」を返却
    Parser->>Parser: extractBalancedJsonArray("FB_PUBLIC_LOAD_DATA_") & JSON.parse()
    Parser->>Parser: 質問一覧抽出 ＆ URL格納用の推奨 entry.xxxxx を推定
    Parser-->>OptionsUI: { title, formResponseUrl, fields, recommendedUrlEntryKey }
    OptionsUI-->>User: フォーム名・エンドポイント・質問候補プルダウンを自動入力

    User->>OptionsUI: 「送信先を保存」をクリック
    OptionsUI->>Perm: permissions.contains / request ({ origins: ["https://target-origin/*"] })
    Perm-->>OptionsUI: 権限許可 (true)
    OptionsUI->>Store: saveDestinations(updated)
    Store-->>SW: chrome.storage.onChanged 発火
    SW->>SW: scheduleRebuildContextMenus() で右クリックメニューを即時更新
```

### 3.3 コンテキストメニューの動的構築ロジック

有効な送信先の件数に応じて、ユーザーが最短のクリック数で操作できるよう右クリックメニューの階層・ラベルを自動的に切り替えています。また、複数のストレージ変更イベントが同時に発火してもメニューID重複エラーが起きないよう Web Locks API で排他制御を行っています。

```mermaid
flowchart TD
    Trigger["トリガー発火 (onInstalled / onStartup / storage.onChanged)"]
    Lock["Web Locks API で排他ロック取得 (link-relay-context-menus)"]
    Load["destinations と preferences を取得"]
    ContextCheck{"enablePageContext が ON?"}
    CtxBoth["contexts = ['link', 'page']"]
    CtxLink["contexts = ['link']"]
    RemoveAll["chrome.contextMenus.removeAll()"]
    CountCheck{"有効な送信先 (enabled) の件数"}

    ZeroMenu["「URL共有先を設定する (Link Relay)」を1件表示 (クリックで設定画面を開く)"]
    SingleMenu["「リンク先URLを『送信先名』へ送信」をトップレベルに1件表示"]
    MultiMenu["送信先ごとに「[Form] 名前 へ送信」「[Webhook] 名前 へ送信」を並べて表示"]

    Trigger --> Lock --> Load --> ContextCheck
    ContextCheck -->|"Yes"| CtxBoth --> RemoveAll
    ContextCheck -->|"No"| CtxLink --> RemoveAll
    RemoveAll --> CountCheck

    CountCheck -->|"0件"| ZeroMenu
    CountCheck -->|"1件"| SingleMenu
    CountCheck -->|"2件以上"| MultiMenu
```

---

## 4. データモデルとストレージ設計（Storage Schema）

すべての永続データは `chrome.storage.local` に以下のスキーマで格納されます。履歴（`history`）は肥大化を防ぐため最新 **30件**（`MAX_HISTORY_ITEMS = 30`）でローテーションされ、ポップアップ上には直近5件が表示されます。

```mermaid
classDiagram
    class ChromeStorageLocal {
        +boolean initialized
        +Destination[] destinations
        +Preferences preferences
        +HistoryRecord[] history
    }

    class Destination {
        +string id
        +string name
        +string type
        +boolean enabled
        +string viewformUrl
        +string endpointUrl
        +string urlFieldKey
        +string urlFieldLabel
        +ExtraField[] extraFields
    }

    class ExtraField {
        +string key
        +string value
    }

    class Preferences {
        +boolean enablePageContext
        +boolean showNotifications
        +boolean stripTrackingParams
    }

    class HistoryRecord {
        +string id
        +number timestamp
        +string targetUrl
        +string destinationId
        +string destinationName
        +string destinationType
        +boolean ok
        +string errorMessage
    }

    ChromeStorageLocal "1" *-- "0..*" Destination : destinations
    Destination "1" *-- "0..*" ExtraField : extraFields
    ChromeStorageLocal "1" *-- "1" Preferences : preferences
    ChromeStorageLocal "1" *-- "0..30" HistoryRecord : history
```

### プレースホルダとトラッキング除去仕様
- **追加フィールドの `{{url}}` 展開**: `extraFields` の `value` に `{{url}}` を含めると、送信時にクリーンアップ後の対象URLへ自動置換されます（例: Slack Incoming Webhook で `text` キーや補足メッセージと組み合わせる用途など）。
- **トラッキングパラメータ除去 (`stripTrackingParams`)**: 有効時は送信前に `utm_*`, `fbclid`, `gclid`, `mc_eid`, `igshid`, `ref_src` をクエリ文字列から自動削除します。

---

## 5. セキュリティと信頼性の技術的ポイント

### 1. 最小権限と `optional_host_permissions`
`manifest.json` で最初から要求する通信先（`host_permissions`）は、`https://docs.google.com/forms/*` と `https://hooks.slack.com/*` の2つのみに限定しています。任意の独自ドメイン Webhook（Zapier, Make, 自社APIなど）を利用する場合のみ、`https://*/*` の `optional_host_permissions` から **該当オリジン単体（`${origin}/*`）の権限だけを保存時に動的リクエスト** します。

### 2. `credentials: 'omit'` による非認証リクエスト保証
Googleフォームの解析（GET）および回答送信（POST）、Webhook送信（POST）のすべてにおいて `fetch(..., { credentials: 'omit' })` を徹底しています。
- ユーザーの Google アカウント Cookie が意図せず送信されることを防ぎます。
- 解析・送信時に `response.url` が `accounts.google.com` へリダイレクトされたかを検知することで、「ログイン必須（非公開）になっていてバックグラウンド送信できないフォーム」を設定段階で即座に判別できます。

### 3. Googleフォーム特有のサイレント失敗検知
Googleフォームの `/formResponse` は、必須項目の欠落や入力値バリデーションエラーが発生した場合でも HTTP ステータス 200 でフォーム再入力画面の HTML を返すことがあります。Link Relay では HTTP ステータスコードだけでなく、**レスポンス HTML 内に `<input type="hidden" name="fvv">` が残存しているか** を検査することで、回答が受理されたか再入力画面に戻されたかを正確に判定します。

### 4. CSP準拠のバランスJSON配列パーサー
Googleフォームの HTML 内に埋め込まれた `var FB_PUBLIC_LOAD_DATA_ = [...];` を取り出す際、`eval()` や `new Function()` は Manifest V3 の Content Security Policy (CSP) で禁止されておりセキュリティリスクも伴います。また単純な正規表現では質問文中の `];` で誤切断されるため、`google-form-parser.ts` の `extractBalancedJsonArray()` では文字列リテラル（`"..."`）とエスケープ（`\"`）の状態を管理しながら角括弧のネスト深さをカウントし、確実に配列リテラルのみを切り出して `JSON.parse()` に渡しています。
