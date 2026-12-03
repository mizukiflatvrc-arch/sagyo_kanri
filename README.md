# hibi — 図書館作業記録

図書館での作業時間、その日の状態、翌日の反動を記録して振り返るWebアプリです。医療的な診断・治療や、復学・就労の可否の判断は行いません。

**[アプリを開く](https://hibi-f9b32.web.app/)**（Googleログインが必要です）

## 主な機能

- Googleログインとユーザーごとのデータ分離
- 図書館の登録・編集・削除、Googleマップへのリンク
- タイムカード方式の入退室と日報、過去の作業記録の手入力・編集・削除・絞り込み
- 集中度・焦り／不安・疲労・自己否定割合の0〜10評価、作業内容・任意の予定・メモ、翌日の反動の追記
- 直前期間との比較を含むPDFレポート（A4縦／横、プレビュー、図書館別比較）、Markdown表のコピー

入退室と日報入力中の状態は複数端末で共有します。退出時刻は日報の確定前でも保持され、あとから入力を再開できます。

## 技術構成

フロントエンドはReact 18・TypeScript・Vite、認証と保存はFirebase Authentication・Cloud Firestore、配信はFirebase Hostingを使用します。PDF生成はpdfmake、LLM要約のバックエンドはCloud Functions for Firebase（第2世代）とVertex AI Geminiです。テストにはVitestとFirestore Emulatorを使用します。

```text
src/
├── components/   共通UI・フォーム
├── contexts/     認証・データ購読・通知
├── hooks/        再利用するReact hooks
├── lib/          Firebase初期化
├── pages/        画面とルーティング先
├── report/       レポート型・要約HTTPアダプター・PDF生成
├── services/     Firestoreアクセス・変換・旧形式の検出
├── styles/       共通スタイル
├── types/        ドメイン型・フォーム型
└── utils/        JST日時・検証・集計・期間比較・Markdown出力
functions/
├── src/          要約API・入力／出力検証・プロバイダー実装
└── tests/        バックエンドの単体テスト
public/           プライバシー説明・robots.txt・日本語フォント
scripts/          デプロイ設定の確認
tests/            Firestore Security Rulesテスト
firebase.json     Hosting・Functions・Emulatorの設定
firestore.rules   ユーザー分離・保存データの検証
```

アプリ側のテストは対象コードと同じディレクトリに置いています。日本語PDF用のNoto Sans JPとライセンスは[public/fonts/](public/fonts/)に同梱しています。

## 開発を始める

Node.js 22 LTSを推奨します（フロントエンドは20以上、Functionsの実行環境は22）。デプロイとEmulatorにはFirebase CLI、Firestore EmulatorにはJava 21以上も必要です。Firebase CLIはプロジェクト依存に含めていません。

```bash
npm install
npm --prefix functions install
npm install --global firebase-tools
cp .env.example .env.local
```

1. FirebaseプロジェクトにWebアプリを登録し、Cloud Firestoreを作成します。
2. AuthenticationでGoogleログインを有効にし、利用するドメインを承認済みドメインへ登録します。
3. [`.env.example`](.env.example)に従い、`.env.local`の6つの`VITE_FIREBASE_*`へWebアプリの構成値を設定します。
4. 実プロジェクトへ接続する場合は、後述の手順でFirestore Rulesを反映します。

```bash
npm run dev
```

開発サーバーは`http://localhost:5173`です。Firebase設定が不足している場合は設定案内画面が表示されます。

`VITE_*`はブラウザに配信される公開設定です。LLMのAPIキーやサービスアカウント鍵は置かないでください。`.env.local`はGit管理対象外です。

## データと保護

Firestoreの保存先はすべてログインユーザーのUID配下です。

```text
users/{uid}/libraries/{libraryId}
users/{uid}/activeSession/current
users/{uid}/sessions/{sessionId}
users/{uid}/sessions/{sessionId}/revisions/{revisionId}
```

- Security Rulesが本人のアクセスだけを許可し、型・値域・更新前スナップショットの同時保存を検証します。
- セッションの編集・翌日追記はトランザクションで更新前データを保存します。更新履歴の閲覧画面は未実装です。
- 入退室と日報確定もトランザクションで処理し、複数端末での重複作成を防ぎます。
- 図書館の削除は論理削除です。記録で使用中の図書館は削除できません。
- ドメインの日付は`Date`、Firestoreでは`Timestamp`を使い、入力・表示・集計はJST基準で扱います。

自由記述はアプリ独自の暗号化をせず保存します。管理権限を持つ運営者は技術的にアクセスできます。詳細は[プライバシーについて](public/privacy.html)を参照してください。

旧暗号化形式（`encryptionVersion: 1`または自由記述の`hibi:e1:`接頭辞）は検出して本文を非表示にし、編集を禁止します。削除は可能ですが、自動復号・移行・削除は行いません。

## レポートとLLM要約

公開ベータのPDFは要約APIを呼び出しません。「作業記録」（初期値ON）で日別詳細に作業内容とメモの原文を載せるかを選べます。以下のLLM要約の説明は、提供を見合わせている機能の仕様です。

`/export`で対象日と日数を指定し、直前の同じ日数の期間と比較したPDFを生成します。数値の集計・比較はアプリ側で行い、LLMは文章の要約だけを担当します。

LLM要約は初期値OFFです。有効にすると、対象・比較期間の作業内容、メモ、状態スコア、図書館名、集計値などをVertex AIへ送信します。要約APIは各期間最大30日で、入力と生成結果を検証します。要約に失敗した場合は、案内から要約なしのPDF生成へ進めます。

フロントエンドは`ReportSummarizer`を通して`VITE_REPORT_SUMMARIZER_ENDPOINT`へFirebase IDトークン付きでPOSTします。Hostingは`/api/report-summary`を東京リージョンの`reportSummary` Functionへ転送します。Vite開発サーバーにはこの転送設定がないため、要約APIを含む確認には後述のHosting Emulatorを使います。

プロバイダーの選択・モデル設定はFunctions側で管理します。現在の実装はVertex AI Geminiのみで、追加時は`ReportSummaryProvider`とfactoryを拡張します。設定の既定値は[reportSummaryProviderConfiguration.ts](functions/src/reportSummaryProviderConfiguration.ts)にあります。

| Functions設定 | 既定値 |
| --- | --- |
| `REPORT_SUMMARIZER_PROVIDER` | `vertex-gemini` |
| `GEMINI_MODEL` | `gemini-3.5-flash` |
| `VERTEX_LOCATION` | `global` |

上書きは`functions/.env.<project-id>`に記載し、Functionsを再デプロイします。実行にはBlazeプラン、Vertex AI APIの有効化、Functions実行サービスアカウントへのVertex AI User（`roles/aiplatform.user`）付与が必要です。認証にはADCを使います。Functionの東京配置はVertex AIの処理場所を東京に限定するものではありません。

## ローカルEmulator

`.env.local`で`VITE_USE_FIREBASE_EMULATORS=true`にして、別ターミナルで起動します。通常の記録機能は`npm run dev`から確認できます。

```bash
firebase emulators:start --only auth,firestore --project demo-hibi
```

この場合、`VITE_FIREBASE_PROJECT_ID`も`demo-hibi`に合わせます。接続先はAuthが`127.0.0.1:9099`、Firestoreが`127.0.0.1:8080`です。

要約も確認する場合は、Vertex AIを利用できる実プロジェクトIDを`VITE_FIREBASE_PROJECT_ID`と以下のコマンドに指定し、`VITE_REPORT_SUMMARIZER_ENDPOINT=/api/report-summary`を設定します。開発者アカウントにはVertex AI Userと、quota projectでのService Usage Consumer権限が必要です。

```bash
gcloud auth application-default login
gcloud auth application-default set-quota-project <project-id>
npm --prefix functions run build
npm run build
firebase emulators:start --only auth,firestore,functions,hosting --project <project-id>
```

`http://127.0.0.1:5000`で確認します。認証・記録保存はローカルですが、Vertex AIへの送信と課金は実際に発生します。

## 検証コマンド

| コマンド | 内容 |
| --- | --- |
| `npm test` | アプリの単体・UIテスト |
| `npm run typecheck` | strict TypeScript検査 |
| `npm run lint` | アプリ・テストのESLint |
| `npm run build` | 型検査と本番用`dist/`生成 |
| `npm run test:rules` | デモプロジェクトのFirestore EmulatorでRulesテスト |
| `npm run check:deploy` | `.env.local`のFirebase構成値・要約endpointの必須チェック |
| `npm --prefix functions test` | 要約API・プロバイダーの単体テスト（外部通信なし） |
| `npm --prefix functions run typecheck` | Functionsとテストの型検査 |
| `npm --prefix functions run lint` | Functions・テストのESLint |
| `npm --prefix functions run build` | Functionsのコンパイル |

通常のアプリ変更ではテスト・型検査・ビルドを、Firestoreの保存処理やRules変更ではRulesテストも実行します。Functions変更ではFunctions側の各チェックも実行してください。

## デプロイ

`.env.local`を`VITE_USE_FIREBASE_EMULATORS=false`、`VITE_REPORT_SUMMARIZER_ENDPOINT=/api/report-summary`にし、上記の検証と`npm run build`を実行します。`check:deploy`は値の有無だけを確認するため、接続先とEmulator設定も確認してください。

```bash
firebase login
firebase deploy --only firestore:rules,firestore:indexes --project <project-id>
firebase deploy --only functions:reportSummary,hosting --project <project-id>
```

保存形式を変更するリリースは、対応するRulesを先に反映してからFunctions・Hostingを反映します。Functionsはpredeployでもビルドされます。ルートのレポート型を参照するため、コンパイル後のentryは`functions/lib/functions/src/index.js`です。

## 未実装

CSV出力、更新履歴の閲覧、アカウント・全データ削除、グラフ、PWA・通知、Firebase App Check、正式な利用規約・問い合わせ先は未実装です。
