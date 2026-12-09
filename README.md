# Link Relay

リンクを右クリックするだけで、Googleフォーム（`formResponse`）や Slack Webhook（ワークフロービルダー / Incoming Webhook）へURLをバックグラウンド送信する Manifest V3 準拠の Chrome 拡張機能です。

## 主な機能

- **リンク右クリック即送信**: Webページ上のリンクを右クリックして送信先を選ぶだけで、画面遷移なしにバックグラウンドでPOST送信します。
- **Googleフォーム自動解析**: 設定画面に `.../viewform` のURLを貼り付けて「フォーム構造を解析」を押すだけで、`FB_PUBLIC_LOAD_DATA_` から `formResponse` エンドポイントと質問項目（`entry.xxxxx`）を自動抽出します。
- **Slack Webhook / JSON Webhook 対応**: Slack ワークフロービルダー（`https://hooks.slack.com/triggers/...`）や Incoming Webhook（`https://hooks.slack.com/services/...`）など任意のJSON POST先を追加・切り替えできます。
- **送信フィードバックと履歴**: 送信結果はデスクトップ通知とツールバーアイコンのバッジ（`OK` / `ERR`）で即時に確認でき、ポップアップから直近の送信履歴も参照できます。

## Chrome / Brave への読み込み手順

1. リポジトリ直下でビルドを実行し、`dist/` ディレクトリを生成します（初回は `mise install` と `pnpm install` も実行してください）。
   ```bash
   mise install
   pnpm install
   pnpm run build
   ```
2. Chrome または Brave で `chrome://extensions`（Brave では `brave://extensions`）を開きます。
3. 右上の **「デベロッパー モード」** をオンにします。
4. **「パッケージ化されていない拡張機能を読み込む」** をクリックし、生成された **`dist` ディレクトリ**（`link-relay/dist`）を選択します。
   - ※ TypeScript 移行前にルートディレクトリ（`link-relay`）を読み込んでいた場合は、一度削除するか「パッケージ化されていない拡張機能を読み込む」から `link-relay/dist` を読み込み直してください。

## ディレクトリ構成

```text
link-relay/
├── manifest.json                 # Manifest V3 定義（ビルド時に dist/ へコピー）
├── .env.example                  # ビルド時デフォルト送信先プリセット用テンプレート（任意）
├── mise.toml                     # 開発ツールバージョン・タスク定義 (Node 26 / pnpm 12)
├── package.json                  # TypeScript / pnpm スクリプト定義
├── tsconfig.json                 # TypeScript 共通設定（strict / 型チェック用）
├── tsconfig.build.json           # dist/ ビルド用 TypeScript 設定
├── icons/                        # 拡張機能アイコン (16px / 48px / 128px)
├── scripts/
│   └── build.ts                  # tsc コンパイル & 静的アセットの dist/ 出力スクリプト
├── src/
│   ├── background/
│   │   └── service-worker.ts     # 右クリックメニュー管理・POST送信・通知処理
│   ├── shared/
│   │   ├── types.ts              # 共有ドメイン型定義
│   │   ├── google-form-parser.ts # Googleフォーム FB_PUBLIC_LOAD_DATA_ 自動解析
│   │   └── storage.ts            # chrome.storage.local 永続化・URL整形
│   ├── popup/                    # ツールバーポップアップ（手動送信・ON/OFF・履歴）
│   └── options/                  # 送信先追加・自動解析・動作設定画面
├── tests/                        # 単体・結合テスト（Node 26 ネイティブ TS 実行）
├── dist/                         # ビルド成果物（ブラウザへ読み込む拡張機能一式・Git管理外）
└── docs/
    └── architecture.md           # アーキテクチャ設計書（Mermaid図付き）
```

## 開発環境とコマンド

ツールチェーンは [mise](https://mise.jdx.dev/)（Node.js 26 / pnpm 12）で管理しています。拡張機能本体のランタイム依存パッケージはゼロです。

```bash
# 初回セットアップ（Node 26 / pnpm 12 と devDependencies の導入）
mise install
pnpm install

# 型チェック (tsc --noEmit)
pnpm run typecheck      # または mise run typecheck

# テストの実行 (Node 26 ネイティブ TypeScript 実行)
pnpm test               # または mise run test

# 拡張機能のビルド (dist/ へ出力)
pnpm run build          # または mise run build

# 型チェック・テスト・ビルドの一括実行
pnpm run check
```

## ドキュメント

- [アーキテクチャ設計書 (`docs/architecture.md`)](docs/architecture.md) — コンポーネント構成、処理シーケンス、ストレージ設計、セキュリティ仕様の詳細
