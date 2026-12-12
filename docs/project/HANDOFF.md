# HANDOFF ── 実装役チャットの引き継ぎ（2026-09-04 時点）

長い履歴を圧縮したもの。詳細は STATE.md（追記のみ・長い）、判断は DECISIONS.md、
手順は SETUP-NEW-MACHINE.md / OPERATIONS.md。**このファイルは「いま何が未処理か」が主。**

## 役割と作法

- 別チャットの**指示役**が設計判断を出し、このチャット（**実装役**）は指示された範囲だけ実装して
  日本語のコードフェンスで報告する。範囲を勝手に広げない。提案が求められたら**実装前に止まる**。
- 報告は実測を添える。数字に根拠が無いときは「根拠が無い」と書く。前提が違っていたら訂正を報告する。
- 常設の制約（原文のまま）:
  本番DBに書き込む作業は事前報告・承認 ／ 本番 serve を止める必要が出たら事前に報告 ／
  推測で片付けない・特定できなければ「特定できなかった」／ 公開済み履歴に触らない・force push 禁止 ／
  VAPID 秘密鍵・ingest トークンは config.credentials、レスポンスにもログにも出さない ／
  VAPID の sub に既定でメールを入れない ／ 通知許可は利用者操作をきっかけに ／
  p256dh・auth を GET に含めない ／ バックアップ検証は複製に対して ／
  AIUSAGE_HOME を設定せずに DB パスだけ差し替えない ／ 未承認マイグレーションを dist に入れない ／
  `/api/*` は絶対にキャッシュしない ／ **docs の識別情報チェックを毎回**
  （gy8000466914 / Gakujun / DESKTOP- / jun-m / 100.x / ts.net ── 追加行のみ grep、0件でコミット）

## 方針の見直し中（12/13〜、約1週間）── 重なる機能は新しく足さない（いちばん新しい節）

- 利用者が自宅PCで **Token Monitor**（github.com/Javis603/token-monitor、v0.108.0）を、こちらのウィジェットと
  並べて試している。12/13 から約1週間。残量の数字はこちらと一致（向こうは残り％、こちらは使用％）。
- 理由: 表示・残量・親機1台に集めて見る・使用量と金額は、他の道具に既にある。こちらにしか無いのは
  「作業完了・エラーを複数PCから集めて知らせる」。不在の3か月で壊れたのはすべて表示と残量取得の側だった
  ── 作る手間より保つ手間のほうが高い。
- **1週間後に決めること（この順）**: ① 表示を Token Monitor に任せるか ② 任せるなら、Claude にログインして
  いないPCで親機の残量が出るか試す ③ この基盤を**通知だけ**に縮めるか。
- **続けてよいもの**（縮めても残る土台）: Codex の二重の元を塞ぐ修正と 47組の複製での予行 ／ 通知まわり
  （子機の沈黙、取得失敗、週次の再通知、文言の修正）／ 取り込みの正しさに関わるもの。
- **止めておくもの**（Token Monitor と重なる）: ウィジェットの新しい見た目や機能 ／ 残量の表示に関わる新機能 ／
  フォーク元 17版ぶんの取り込み（範囲は方針が決まってから）。
- 壊れたものを直すのは、どちら側でも構わない。**止めるのは、新しく足すこと。**
- **副作用**: Token Monitor は Windows で Claude の鍵を自分で更新し、`~/.claude/.credentials.json` を**書き換える**
  （既定で有効）。こちらの更新タスクと同じファイル。試用中に Claude Code が急にサインアウトしたら、最初に疑うのはこれ。
  **こちらの更新タスク（`~/.aiusage/claude-token-refresh.cjs`）は、いまは変えない。** 起きてから切り分ける
  （先に手を入れると、どちらが原因か分からなくなる）。
- 切り分けの起点（12/13 00:35 に読んだ値。資格情報の中身は読まず、時刻だけ）:
  - 資格情報ファイルの最終書き込みは 12/12 23:19:10（利用者の `/login`）。それ以降は誰も書いていない。
    Token Monitor はこの時点で起動中。
  - アクセストークンの期限は 12/13 07:19:10。こちらのタスクが動くのは期限の15分前から。
    資格情報を書き換えさせたときは、ログ（`~/.aiusage/claude-token-refresh.log`）に「refreshed, now expires …」を1行残す。
  - ファイルの更新時刻が動いたのにその行が無ければ、書いたのはこちらのタスクではない
    （Claude Code 本体か Token Monitor かは、これだけでは分からない）。
- 利用者側: Claude Code は再ログイン済み（実測 12/12 23:19）。職場PCの `set-hub` は利用者の判断で後回し
  → 職場PCの週次の沈黙通知（次は 12/17）が届き続けるのは想定どおり。ノートPCも未対応。

## 2026-12-12 の追記（3か月の不在のあと。下の節より新しい）

- **本番 serve は 12/12 22:48 に反映済み**（`9cd9603`、`-WithWeb`。ハブの aiusage-update.cmd は
  今後ウェブも作る）。tailnet 側の bind も戻った。
- **未反映（次の更新で入れる。12/14 06:47 より前に）**: `05cbca6`（「N回目」を外す）、`cfc1a81`（Codex `.jsonl` も
  丸ごと読んで照合）、`323000d`（枠が1つでも戻れば障害は終わり ── **これが無いと 12/14 06:47 に誤報**）、
  ノートPCの沈黙の期限 60日（ハブの config.json `hubSilenceHours`）。
- 12/12 23:19 に `/login` 済み。サインインの寿命は実測 28.10日（次の失効 2027-01-10 01:39 の見込み）。
- **利用者の操作待ち**: 職場PC・ノートPCで `set-hub`（利用者の判断で後回し）。
- 実測待ち: 次の PC 再起動後、serve.log の「after N attempts over M min」（bind 再試行の本番での初回）。
- 判断待ち: 47組の削除（予行済み。ハブ15組は消せる。職場PC32組は職場PCが全行を送り直すと戻る ── 順番の判断が要る）。
- スクラッチの場所が変わった（セッションごと）。補助スクリプトは残らない前提で、使う直前に書く。

## いまの状態（HEAD `f50af9c`、push 済み）

- 構成: ハブ＝自宅PC（このPC、port 3847、tailnet にも bind → `/api/*` はログイン必須）。
  spoke＝職場PC・ノートPC。ウィジェットは全台ハブへ HTTP でログインして読む（D29）。
- **本番 serve は 2026-09-03 01:03 起動のプロセスのまま**（`c96753c` 時点のコード）。
  それ以降の CLI/ウェブ変更（no-parse 稼働時間化 `119b8dd`、ホーム利用枠 `6fbc674`、テーマ `52ce08c` `f50af9c`）は
  **本番に未反映**。`packages/cli/dist` は `970d9aa` 時点で再ビルド済みだが、**dist/web は古い**
  （ウェブは `aiusage-update.cmd -WithWeb` で入る）。反映には serve 再起動＝**承認が要る**。
- ウィジェット（このPC）: 普通サイズ・畳んだ状態・theme=system・本番ハブ。単一インスタンスロックあり。

## 未処理（承認待ち・利用者待ち）

1. **8-b**: このPCの `aiusage-serve` タスクを `wscript.exe` ＋ `start-serve-hidden.vbs` に差し替える
   （`Set-ScheduledTask -Action`。実測済み・管理者不要）。いまも5分ごとに cmd の窓が出ている。
2. **`aiusage-widget` タスク登録**（このPC・SETUP 11-5b）。`start-widget.cmd` / `.vbs` は生成済み。
3. **dist 反映**（上記。serve 停止→再起動、`aiusage-update.cmd -WithWeb`）。
4. 利用者の実測待ち: PC 再起動後にウィジェットが自動で出ること ／ `system` のまま OS のテーマを
   切り替えて窓が追随すること ／ 職場PCの取り込み（`~/.aiusage/aiusage-update.cmd`、PATH に無い）。
5. 利用者の判断待ち: ホームの閾値バナーと常時カードを両方残すか（画像は送付済み）。
6. 未計算: `palette.cjs` の kohaku / terminal の `--mark-*` は暫定値で**コントラスト未確認**
   （light/dark/mono は計算済み）。
7. 保留の古い項目: 黙った spoke の段階3・4、upstream issue 起票（10件）、`/api/quotas/refresh` の連打制限、
   packaged ビルドの未走行分岐と `isPackaged` の代用（STATE 参照）。

## 今日までに入った主なもの（1行ずつ）

- `/api/quotas` は `quota_current` から返す（上流を叩かない）。ウィジェットは1回の取得を両表示で使う。
- ウィジェット: 401 でも unreachable でも起動して窓に理由を出し、届くまで poll。pid ファイル判定は撤去。
- 帯（折りたたみ）／4段階サイズ（zoomFactor は初回だけ移行）／ツール印 ●■◆ ／ 数字入り帯。
  Windows の枠なし窓は高さ 39 px（透過ありなら 64）より低くならない → `FRAMELESS_MIN_HEIGHT_WIN`。
- 設定パネルは既定値でなく状態を見せる（アドレスの実値・パスワードの3状態）。
- テーマ: **色の表は `scripts/theme/palette.cjs` 1つ**。`generate.cjs` が web/widget の CSS を生成し、
  `--check` が両パッケージの pretest/build で鮮度を止める。**生成 CSS を手で編集しない。**
  白黒（mono）は L から計算で 文字4.5 / 図形3 を保証。トレイの色はテーマ対象外。
- ウェブ: ホーム最上部に利用枠カード（`QuotaCard.svelte`、`$lib/quota.js`）。fetchQuotas は1回。
- no-parse 警告は稼働時間で測る（min(実間隔, 想定間隔) の累積。境目なし）。

## 検証の道具（スクラッチは掃除で消える。必要なら作り直す）

- 使い捨て serve: `AIUSAGE_HOME=<dir>`（**そのディレクトリ自体が .aiusage 相当**。`.aiusage/` を切らない）、
  `config.json` に host 127.0.0.1・credentials 無し・quotaSnapshotInterval 0 → API が開く。`cache.db(-wal,-shm)` を複製。port 3998。
- ウェブ preview: `.claude/web-dev.mjs`（未追跡）が vite dev を 5173 で起動し `AIUSAGE_API` で 3998 へ proxy。launch.json の "web"。
  本番ハブはログインを要求するので proxy 先にしない。ログインはこちらでは行わない。
- 窓の計測: EnumWindows でタイトル一致を探す（`Process.MainWindowHandle` は SetWindowPos 後に外れる）。
  画像は Electron で offscreen capture（**URL は引数でなく環境変数で渡す** ── 既定アプリが URL 引数を横取りする）。
- ウィジェットの kill: `Stop-Process` が拒否されることがある → `Invoke-CimMethod -MethodName Terminate`。
  ExecutablePath の無い electron.exe は幽霊。プロセス数で数えない。
- 落とし穴: CRLF ファイルでは複数行アンカーを `\r?\n` で ／ bash ヒアドキュメントはバックスラッシュを食う → スクリプトは Write ツールで ／
  PowerShell で config.json を読まない（`ConvertFrom-Json` の失敗出力に秘密が出た前歴） ／
  GUI の Electron は stdout を出さない ／ 出力を絞りすぎると「スクリプトが無い」が「窓が無い」に見える。
