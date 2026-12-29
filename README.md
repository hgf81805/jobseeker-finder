# ポスト検索

Threads の日本語投稿から、転職を考えている本人のつぶやきを探す社内ツール。throk の API を使い、業者の書き込みと削除済みの投稿を除外する。

## 構成

- `public/`：画面（ログイン・検索と、管理ページ）。`common.js` は全ページ共通の小物
- `netlify/functions/`：ログインと throk への中継 API（`/api/*`）。1ファイルが1つの API
- `netlify/lib/`：API の共通部品
  - `http.mjs`：応答の形（エラーの返し方）と、投稿コード・ユーザー名・URL などの検査
  - `guard.mjs`：ログイン・管理者（メインアカウント）の確認と、アカウントごとの絞り込み
  - `auth.mjs`：ログインの照合とクッキー ／ `db.mjs`：Supabase の読み書き ／ `access.mjs`：アクセス記録
  - `budget.mjs`：1日のクレジット上限 ／ `throk.mjs`：検索サービス ／ `notify.mjs`：LINE 通知 ／ `insights.mjs`：AI読み取り
- `netlify.toml`：Netlify の設定
- `supabase/schema.sql`：Supabase に作るテーブル（SQL Editor に貼って実行）

## Netlify の環境変数

| 変数 | 内容 |
|---|---|
| `THROK_API_KEY` | throk の APIキー（developer.throk.ai で発行） |
| `LOGIN_HASH` | 許可するメールアドレスとパスワードの組のハッシュ |
| `LOGIN_SALT` | ハッシュのソルト（`jf-login-v1`） |
| `LOGIN2_PASSWORD` | サブアカウント（hgf51805@gmail.com）のパスワード（8文字以上）。未設定ならサブアカウントではログインできない |
| `LINE_CHANNEL_TOKEN` | LINE公式アカウント（Messaging API）のチャネルアクセストークン（長期）。検索のたびの通知に使う（任意） |
| `LINE_NOTIFY_TO` | 通知を受け取る LINE のユーザーID（U で始まる33文字。複数はカンマ区切り）（任意） |
| `SESSION_SECRET` | ログイン Cookie の署名用のランダムな文字列 |
| `SUPABASE_URL` | Supabase の Project URL（任意。無ければ候補一覧と1日の上限は無効） |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase の service_role キー（サーバー専用。画面側には出さない） |
| `DAILY_CREDIT_LIMIT` | 1日（日本時間）に使えるクレジットの上限。省略時 500 |
| `ANTHROPIC_API_KEY` | Claude API のキー（任意。AIで「段階・職種・地域・悩み」を読み取る機能に使う） |

`LOGIN_HASH` は `sha256("<LOGIN_SALT>|<小文字のメールアドレス>|<パスワード>")` の16進表記。

## Supabase に記録するもの

- `candidates`：表示した投稿と進み具合（未対応・声かけ済・返信あり・面談・成約・対象外・業者）とメモ
- `authors`：投稿者。業者フラグが付いた人は次の検索から外す
- `searches`：検索の履歴（条件・件数・使ったクレジット）
- `usage_log`：外部APIの呼び出しごとの使用量。1日の上限の判定に使う
- `skipped_posts`：存在確認で外れた投稿（業者・削除済み）。次の検索では確認せずに外す

同じキーワードを前に検索していれば、その1日前より後の投稿だけを取る（画面のチェックで切り替え）。
- `post_insights`：AI（Claude）が投稿から読み取った内容。同じ投稿は二度分析しない
- `app_settings` の `outreach_summary`：「声かけ数」タブに出す集計（週ごと・月ごと・週ごとの1件ずつ）。threads-bot が毎晩書く。このアプリで書き換えるのは「初回声かけから外す／戻す」を押した時の数え直しだけ。
- `app_settings` の `outreach_overrides`：「初回声かけから外す／戻す」を押した記録（{自分の返信リンク: "対象外" または ""}）。threads-bot の夜間処理がシートに取り込んだら消す。
  書くのは threads-bot の夜間処理（`scripts/hrnp/outreach_log.py`）で、毎晩上書きする。
  1件ずつの中身・判定基準・返信先リンクの入力は threads-bot の「声かけ記録」ページ（https://threads-bot.netlify.app/outreach）。

## アカウントとデータの分け方

- ログインできるのは メイン（LOGIN_HASH の組）と サブ（hgf51805@gmail.com ＋ LOGIN2_PASSWORD）の2つ。
- 候補・検索履歴・投稿者（業者の印・プロフィール）・外した投稿・AIの読み取り・ラベルは、各テーブルの `owner` 列（`main` / `hgf`）でアカウントごとに分かれる。APIはログイン中のアカウントの行だけを読み書きする。
- 1日のクレジット上限は2つの合計で数える（同じ throk 契約のため）。`usage_log.owner` で内訳が分かる。
- `/up`・`/credits`・`/access` はメインアカウントだけが開ける。
- 移行は `supabase/migrate-accounts.sql`（それまでのデータはすべて `main`）。

## LINE通知

- 検索のたびに（`/api/record` を受けたとき）、アカウント・キーワード・条件・表示/除外件数・使ったクレジット・今日の合計・IP（登録名）を LINE に送る。
- 送り先は Messaging API の push（無料のコミュニケーションプランは月200通まで）。`LINE_CHANNEL_TOKEN` と `LINE_NOTIFY_TO` が無ければ送らない。
- `/up` の「テスト通知を送る」で設定を確かめられる（メインアカウントだけ）。
