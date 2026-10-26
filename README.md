# hibi — 図書館作業記録

図書館での作業時間、その日の状態、翌日の反動を記録して振り返るWebアプリです。医療的な診断・治療や、復学・就労の可否の判断は行いません。

**[アプリを開く](https://hibi-f9b32.web.app/)**（Googleログインが必要です）

## 主な機能

- Googleログインとユーザーごとのデータ分離
- 図書館の登録・編集・削除、Googleマップへのリンク
- タイムカード方式の入退室と日報、過去の作業記録の手入力・編集・削除・絞り込み
- 集中度・焦り／不安・疲労・自己否定割合の0〜10評価、作業内容・任意の予定・メモ、翌日の反動の追記
- 直前期間との比較を含むPDFレポート（A4縦／横、プレビュー、図書館別比較）、Markdown表のコピー、任意のLLM要約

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

`/export`で対象日と日数を指定し、直前の同じ日数の期間と比較したPDFを生成します。数値の集計・比較はアプリ側で行い、LLMは文章の要約だけを担当します。

AI要約は初期値OFFです。Googleログイン済みユーザーは、ONにして生成前の説明に同意した場合に利用できます。OFF時は要約APIを呼びません。通常PDF・Markdown・Firestoreへの記録保存はAIに依存せず、停止・障害時も利用できます。要約失敗時は「要約なしで続ける」から通常PDFへ進めます。利用者ごとの回数制限とモデル選択UIは設けていません。

送信対象は対象・比較期間の日付、図書館名、滞在時間、作業内容、自由メモ、状態スコア、アプリで計算した集計値・比較値です。各期間最大30日、日別本文は各4000文字までです。本文中に書かれた個人情報も含まれます。認証UID・メールアドレス・IDトークンをモデルへの専用項目として渡しません。入力・生成JSON・作業日を共通のAPI境界で検証します。数値の正確さや医学的判断をAIに委ねる設計ではありませんが、文章の事実性を完全に保証するものでもありません。

フロントエンドの`ReportSummarizer`とサーバーの`ReportSummaryProvider`・factoryを維持し、`vertex-gemini`と`local-ollama`をサーバー設定で切り替えます。ブラウザから接続先・モデル・プロンプトは指定できません。自動的に別プロバイダーへ切り替える処理はありません。

`VITE_REPORT_SUMMARIZER_ENDPOINT=/api/report-summary`へFirebase IDトークン付きで通信します。Hostingはこのパスを東京リージョンの`reportSummary` Functionへ転送します。AI ON時のみ、まずGETで利用状況と公開用の提供元・データ取扱い説明を取得します。このGETには記録を含めません。既存のPDF確認ダイアログの「データ送信に同意して生成」で、説明IDを付けてPOSTします。提供元・送信先・モデル・取扱い説明の変更でIDが変わり、古い同意は409で拒否します。説明文を改訂する場合は`report-summary-consent-v1`の版も更新してください。確認画面に表示した説明は保存しないため、毎回確認します。旧フロントエンドから同意IDなしのPOSTも拒否されます。

### サーバー設定とプロジェクト

設定サンプルは[functions/.env.example](functions/.env.example)です。`functions/.env.<Firebase project-id>`に設定し、プロバイダー設定の反映にはFunctionsの再デプロイ（Emulatorは再起動）が必要です。実際のデプロイ・権限変更は運営者が別途実施します。

| Functions設定 | 既定値・用途 |
| --- | --- |
| `REPORT_SUMMARIZER_PROVIDER` | `vertex-gemini` / `local-ollama` |
| `VERTEX_PROJECT_ID` | 空ならFunctionsの実行プロジェクト |
| `GEMINI_MODEL` | `gemini-3.5-flash`（既存値を維持。利用可能性は実環境で確認） |
| `VERTEX_LOCATION` | `global` |
| `OLLAMA_BASE_URL` | 空。OllamaのベースURL（`/api/chat`を含めない） |
| `OLLAMA_MODEL` | 空。サーバーに導入したモデル名 |
| `OLLAMA_DATA_HANDLING` | 空。Ollama選択時は実際の保存・ログ・保持期間の説明が必須 |
| `OLLAMA_AUTH_TOKEN` | 任意。認証付きリバースプロキシ向けBearerトークン、サーバー環境のみ |

リポジトリの`.firebaserc`とローカルの`VITE_FIREBASE_PROJECT_ID`はともに`hibi-f9b32`です。従来はVertexにもFunctions実行プロジェクトIDを渡しており、別のVertexプロジェクトの指定はありませんでした。`VERTEX_PROJECT_ID`を明示すればGoogle Cloud無料トライアル側の別プロジェクトへ推論だけを向けられます。Firebase Adminの初期化と`getAuth(app).verifyIdToken`はFirebase側のままで、`GCLOUD_PROJECT`・`GOOGLE_CLOUD_PROJECT`やクライアントのFirebase設定を書き換えないでください。停止設定の参照先もFirebase側のFirestoreです。実際のクラウドの構成・課金状態は未確認です。

VertexにはADCを使用します。人間が確認する項目は、Firebase Functionsを利用できる課金構成（通常Blaze）、Vertex側の課金アカウントの有効性・トライアル適格性・残高・期限、Vertex AI API、モデル・リージョン・クォータです。Functionsの実際の実行サービスアカウントに対し、Vertex側プロジェクトのVertex AI User（`roles/aiplatform.user`、必要に応じてより限定した権限）を確認してください。別プロジェクトでも権限はVertex側に必要です。ローカルADCのquota projectではService Usage Consumer（`roles/serviceusage.serviceUsageConsumer`）の要否も確認します。Functions実行アカウントにはFirebase側Firestoreの設定文書を読むIAM権限も必要です。管理者権限や鍵の配布で代用しないでください。[Vertex IAMの公式説明](https://cloud.google.com/vertex-ai/docs/general/access-control)を参照してください。

Google Cloud無料トライアルは、90日またはクレジット消費で終了する暫定基盤です。既利用アカウントなどでは対象外となり、対象サービスにも制約があります。Firebaseと別プロジェクトにしてもFunctions等の費用まで無料になるとは限りません。実際の[無料トライアル条件](https://cloud.google.com/free/docs/free-cloud-features)と課金画面を人間が確認してください。本改修では課金変更・リソース作成・IAM変更を行っていません。トライアル終了時は下記の停止スイッチをOFFにします。Firebase側の記録基盤自体が稼働している限り、通常の記録・PDF生成はAIの利用期限に依存しません。

Google Cloudの規約上、事前の許可・指示なしに学習・調整に利用しないことと、保持が一切ないことは異なります。不正利用監視などの保持があり得ます。[データガバナンスの公式説明](https://cloud.google.com/vertex-ai/generative-ai/docs/vertex-ai-zero-data-retention)と実アカウントに適用される契約を確認してください。本実装は検索・Maps等のgroundingやアプリ側でのプロンプト保存を追加していません。Functionの東京配置はVertexの処理場所を東京に限定しません。提供元や保持方針を変更するときはサーバーの説明と[プライバシーページ](public/privacy.html)も更新します。

### AI要約だけの停止・再開（再デプロイ不要）

Firebase側Firestoreの`config/reportSummary`文書にあるBooleanの`enabled`が`true`の場合のみAIを呼びます。文書なし・フィールドなし・型違い・読取失敗では停止します。初回は停止状態なので、人間が設定内容を確認してからFirestoreコンソールで文書を用意してください。一般利用者は既存Rulesの末尾の拒否ルールでこの文書を読み書きできず、管理画面は追加していません。

- 停止：Firestoreコンソールで`enabled`をBoolean `false`にする。
- 再開：同じ文書の`enabled`をBoolean `true`にする。
- 毎リクエストでサーバーが再読取し、キャッシュしません。確認画面を開いた後に停止してもPOSTを503で拒否し、LLMを呼びません。判定済み・送信済みのリクエストは取り消せません。
- UIは停止時にAIをOFFにして通常PDFの確認へ進みます。POST時の停止・障害も要約なしPDFへの案内を表示します。

これは公開規模を限定した停止機能で、予算の厳密な上限ではありません。認証済み利用者の連続利用を制限しないため、費用・クォータ・濫用の監視と停止判断は運営者に残ります。Googleログインは大学所属の保証でもありません。App Check、所属・招待制限、利用規約・問い合わせ先は未実装です。QR案内だけでアクセスを限定できるとは扱わないでください。

### Ollamaへ切り替えるとき

`REPORT_SUMMARIZER_PROVIDER=local-ollama`、`OLLAMA_BASE_URL`、`OLLAMA_MODEL`、`OLLAMA_DATA_HANDLING`をサーバーで設定します。必要なら`OLLAMA_AUTH_TOKEN`を保護されたサーバー環境から渡します。実値はGitや`VITE_*`へ入れません。通常のFunctions `.env`は秘密管理基盤ではないため、認証情報の保管・注入方法は公開前に運営者が決定してください（Secret Managerを利用する場合はFunctionsへのシークレットのバインド設定が別途必要です）。

Ollamaアダプターは[公式Chat API](https://docs.ollama.com/api/chat)の`POST /api/chat`を使い、`stream: false`と共通JSON schemaを送ります。25秒のタイムアウト、HTTPS（ローカル実行のloopbackのみHTTP許可）、リダイレクト拒否を設けています。不正な出力はVertexと共通の検証で拒否します。停止・接続失敗・タイムアウト時にVertexへフォールバックしません。

Cloud Functionsの`127.0.0.1`は自宅サーバーではありません。自宅側への到達経路、TLS・アクセス制御、必要な認証付きプロキシ、モデルの配置・ライセンス、日本語と構造化出力の品質、25秒内に完了する性能、プロキシを含む本文ログ・保持方針は別途整備が必要です。本改修はモック通信までで、実Ollamaサーバーへの通信成功を確認していません。切替時は一度AIを停止し、説明・プライバシーを更新してFunctionsを反映し、架空データで確認した後に再開してください。

## ローカルEmulator

`.env.local`で`VITE_USE_FIREBASE_EMULATORS=true`にして、別ターミナルで起動します。通常の記録機能は`npm run dev`から確認できます。

```bash
firebase emulators:start --only auth,firestore --project demo-hibi
```

この場合、`VITE_FIREBASE_PROJECT_ID`も`demo-hibi`に合わせます。接続先はAuthが`127.0.0.1:9099`、Firestoreが`127.0.0.1:8080`です。

要約も確認する場合は、以下の`<project-id>`と`VITE_FIREBASE_PROJECT_ID`をFirebase側プロジェクトに揃え、`VITE_REPORT_SUMMARIZER_ENDPOINT=/api/report-summary`を設定します。別のVertexプロジェクトを使う場合はサーバーの`VERTEX_PROJECT_ID`だけに指定してください。開発者アカウントにはVertex AI Userと、quota projectでのService Usage Consumer権限が必要です。

```bash
gcloud auth application-default login
gcloud auth application-default set-quota-project <project-id>
npm --prefix functions run build
npm run build
firebase emulators:start --only auth,firestore,functions,hosting --project <project-id>
```

`http://127.0.0.1:5000`で確認します。停止スイッチはFirestore Emulator側の`config/reportSummary`で設定します。Auth Emulator用の環境設定は本番に持ち込まないでください。認証・記録保存はローカルですが、AIを有効化するとVertex AIへの送信と課金は実際に発生します。実ユーザーの記録は使わず、架空データだけで確認してください。ローカルOllamaの確認ではADCの代わりに上記Ollama設定を使います。

確認手順は、(1) AI OFFで通常PDFと記録保存、(2) スイッチなし／falseでAIが呼ばれず通常PDF、(3) trueで提供元と送信内容が確認画面に表示され、キャンセルでは本文送信なし、(4) 同意後の架空データ要約、(5) 確認画面を開いた後にfalseへ変更して停止案内、(6) Ollama接続失敗から通常PDFへ進みGoogleへの通信なし、です。自動テストでは認証失敗、不正入力・出力、同意IDの不一致、停止文書へのクライアントアクセス拒否も検証します。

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
