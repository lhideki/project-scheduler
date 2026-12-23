---
name: schedule-adjust
description: >-
  Project Scheduler の保存JSON（project_scheduler.html の「書き出し」ファイル、schemaVersion:1）を
  読み書きして、依存関係・進捗率・スプリント・リソースを踏まえたスケジュール調整を行う。
  「このタスクを2週間後ろ倒しして依存タスクを自動調整」「担当者がかぶらないように平準化」
  「着手済みの遅延を踏まえて引き直す」等の依頼で使う。画面操作ではなくJSONファイルを編集する。
---

# Project Scheduler スケジュール調整スキル

Project Scheduler（単一HTMLのWBS/ガントツール）の保存JSONを直接編集して、スケジュールを
調整するためのスキル。CPM再計算・リソース平準化・整合性チェック・変更影響レポートは同梱の
CLI（`cli.mjs`）が担当する。**CLIはJSONファイルを一切書き換えない。** 保存は必ず
「レポート提示 → ユーザーの保存可否判断 → エージェントが書き込み」の順で行う。

## 前提

- **Node 18 以上**が必要（`cli.mjs` の実行に使う。追加の `npm install` は不要）。
- 対象ファイルは Project Scheduler の「書き出し」で生成したJSON（`schemaVersion: 1`）。
  Web アプリと往復する場合は、アプリを `?schedule=<キー>` で開いて同じローカルJSONファイルに
  関連付けておくと、ここで編集した内容がリロードで反映される。関連付けていない場合は
  ユーザーに「アプリの『読み込み』で取り込んでください」と案内する。
- CLI（`cli.mjs`）は **この `SKILL.md` と同じディレクトリ**にある。以下では `CLI` と表記し、
  `node <このディレクトリ>/cli.mjs …` の形で実行する。
  - リポジトリ内で作業する場合の実体は `.claude/skills/schedule-adjust/cli.mjs`。
  - プラグインとして導入した場合は `${CLAUDE_PLUGIN_ROOT}/.claude/skills/schedule-adjust/cli.mjs`。

## JSON データモデル（要点）

完全な仕様は `docs/json-format.md`（リポジトリ内）を参照。調整で触るのは主に `tasks[]`:

| フィールド | 意味 | 調整での扱い |
| --- | --- | --- |
| `startDate` | 開始日の**入力（ヒント）**。YYYY-MM-DD | 通常表示では固定ピンとして尊重される。「自動スケジューリング実行」（`--reschedule`）では無視され、依存関係ベースの日程で上書きされる（平準化OFFなら CPM 最短、ON なら平準化後の配置日） |
| `duration` | 工数（人日） | 見積り変更で編集。着手済みでも満額で計算される（残工数の自動分割はしない） |
| `predecessors[]` | 先行タスク `{id, type: FS/SS/FF/SF, lag}` | 依存の追加・変更。依存はリーフタスクに付ける（グループに付けない） |
| `progress` | 進捗率 0〜100 | `> 0`（着手済み）のタスクは常に現在の `startDate` に固定され、自動スケジューリングの対象外になる |
| `sprintIds[]` | 所属スプリント | スプリント開始日が開始日の下限（後ろ倒しのみ）になる |
| `milestone` / `milestoneMode` / `fixedDate` | マイルストーン設定 | `fixed` の固定マイルストーンだけ期日から逆算表示される |

`parentId` で階層を表現。他タスクから `parentId` 参照されているタスクが「グループ」で、
グループは工数・依存・スプリントを持たない。

`projectName`（トップレベル、任意の文字列）は表示用の名前です。前後の空白を除き、未設定・空白のみは空文字列になります。`plan` の `proposed` は編集後JSONの名前を保持します。日程スナップショットへは含めず、復元時も現在の名前を維持します。名前の変更ではファイル名・保存先・`schedule` のキーを変更しません。名前非対応の旧HTML・CLIでは名前が失われるため、対応版を組み合わせて使ってください。

`calendarExceptions[]`（トップレベル、任意）は非稼働日カレンダーの上書き指定。
`{ date: "YYYY-MM-DD", type: "holiday" | "workday", name?: string }` の配列で、
`holiday`（UIラベル「休日」）= 平日を非稼働日にする、`workday`（UIラベル「稼働日」）= 土日・祝日・
`holiday` 指定でもその日を稼働日にする＝最優先。CLI は「土日 ＋ 日本の祝日 ＋ `calendarExceptions`」を
織り込んで CPM・リソース平準化を計算する。旧形式JSON（キーなし）は空配列扱い。

**実効スケジュール（`schedStart`/`schedFinish`/`critical`/`float`）は常に再計算され、
`tasks[]` には保存されない。** 確定した時点のスケジュールは `versions[]` スナップショットに凍結される。
`levelingOn`（トップレベル、boolean）がリソース平準化トグルの状態。
新しいフルスナップショットは保存時の条件を `rawLevelingOn`（boolean）にも記録し、復元時に再適用する。
`plan` の「調整前」スナップショットには、変更後の `--leveling` 指定ではなく元データの条件を保存する。
この項目が無い旧スナップショットは、元の条件が不明なため復元時の現在設定を維持する。
その場合、保存済みの比較表示と再計算後の日程が一致するとは限らない。比較用データのみの旧形式は復元不可。

## CLI リファレンス

出力は常に構造化JSON（stdout）。`ok` はCLIの処理結果であり、日程の妥当性は別の項目で確認する。

- ファイルを読めない・JSON構文が壊れている場合は、全コマンドで `ok: false` と `error` を返し、終了コードは1。
- `recalc` / `plan` / `explain` が共通検証で入力を拒否した場合も `ok: false`（終了コード1）。`issues[]` の `code` / `path` / `message` で不正な型・日付・参照などを確認する。`plan` は元ファイルと編集後ファイルの両方を検証する。
- `validate` の共通検証による拒否は `ok: true`、`valid: false`、`schemaValid: false`、`issues[]`（終了コード0）。この経路には `scheduleChecks` は付かない。読み込める自己依存・依存循環なども `valid: false` になるが、`schemaValid` は `true`。
- `plan` が入力を読み込めても、編集後の自己依存・依存循環や計算失敗で提案を出せない場合は `ok: true`、`blocked: true`、`reason`、`integrityIssues[]`（終了コード0）。入力拒否の `issues[]` と取り違えない。

終了コード0や `ok: true` だけで成功と判断せず、`validate` の `valid`、`plan` の `blocked` と `proposed` を確認する。

```
node <CLI> validate <file> [--leveling on|off|auto]
node <CLI> recalc   <file> [--leveling on|off|auto]
node <CLI> forecast <file> --as-of YYYY-MM-DD
node <CLI> plan     <original.json> <edited.json> [--reschedule] [--leveling on|off|auto]
node <CLI> explain  <file> --task <taskId> [--leveling on|off|auto]
```

### `validate <file>`
スキーマ検証＋参照整合性（存在しない親/担当者/スプリント/先行タスク、自己依存、循環依存、
スプリント期間重複、`calendarExceptions` の日付書式・type、同一日の休日＋稼働日の競合）に加え、
アプリの「依存関係の矛盾」と同じ判定（`src/lib/dependencyIssues.js`）を行う。
`valid`（error が無いか）と `issues[]`（`severity: error|warning`）を返し、入力検証に成功した場合は `scheduleChecks` も付く。
- 依存関係の矛盾の `code`:
  - `dependency-cycle`（error）… 循環参照。グループを介した循環（タスクAがグループGに依存し、
    G配下のタスクBがAに依存）も含む。`ids` は循環に含まれる全タスク、`dependencyPath` は循環の経路。`path` はJSON内の対象項目の位置です。
  - `self-dependency`（error）… 自分自身を先行タスクにしている（エンジンは無視するため依存関係が効いていない）。
  - `predecessor-missing`（error）… 存在しないタスク（削除済み等）を先行タスクにしている。
  - `dependency-violation`（warning）… 表示中の開始日が依存関係（FS/SS/FF/SF・ラグ）の条件を
    満たしていない。着手済み（`progress > 0`）のタスクは対象外。`plan --reschedule`
    （＝「自動スケジューリング実行」）で解消する。`requiredDate`（必要な日付）・`actualDate` 付き。
  - `fixed-milestone-overrun`（warning）… 依存関係から求めた最早日（または表示中の日程）が固定
    マイルストーンの `fixedDate` を超えている。平準化 ON/OFF に関わらず判定する。
- `dependency-violation` / `fixed-milestone-overrun` は表示スケジュールで判定するため、`--leveling`
  （既定 `auto` = JSON の `levelingOn`）の条件で計算する。平準化 ON では手入力の開始日が下限扱いに
  なるため、`dependency-violation` は原則出ない。型エラー・ID重複・親子循環などは入力検証で拒否され、
  `schemaValid: false` と `issues[]` を返す（`scheduleChecks` は付かない）。読み込み後の日程計算に
  失敗した場合は `scheduleChecks.performed: false` と `reason` を返す。

### `forecast <file> --as-of YYYY-MM-DD`
指定日の進捗率から総工数・残工数と延長候補を返す。観測日、稼働日の数え方、
除外条件、影響の確認方法は [schedule-forecast](../schedule-forecast/SKILL.md) を参照。
工数を自動変更しない。選んだ候補の影響は `plan` で確認する。

### `recalc <file>`
非破壊。現在のファイルの実効スケジュールを返す（アプリを開いた状態と一致）。
`tasks[]`（`schedStart`/`schedFinish`/`critical`/`float`/`progress`）、`projectEnd`、
`sprintConflicts`、`levelWarnings`（稼働上限内に割り当てきれなかった警告）、`dependencyIssues`
（アプリのヘッダー「依存関係の矛盾」と同じ一覧。形式は `validate` の issue と同じ）、`integrityIssues`。
**現状把握・what-if 確認に使う。**

### `plan <original.json> <edited.json>`
**変更影響レポート＋提案JSONを返す。ファイルは書き換えない。**
- `original.json` = 現在のファイル、`edited.json` = ユーザー依頼の編集を適用したコピー。
- 既定（`adjust` モード）: 編集内容だけを反映。既存の `startDate` ピンは残す。
- `--reschedule`: 「自動スケジューリング実行」相当。全リーフの `startDate` を依存関係ベースの
  日程へ書き戻す（固定マイルストーン自身は `fixedDate` 由来）。依存タスクを広くカスケードさせたい
  ときに使う。平準化 ON（`--leveling` の解決結果が true）のときは、CPM 最短ではなく**平準化後の
  配置日**（＝平準化 ON 時の表示スケジュールと一致する日付。一致するまで書き戻しを繰り返す）を書き戻す。
- 返り値:
  - `blocked: true` … 読み込み後の整合性エラーまたは計算失敗で提案なし。`reason` と `integrityIssues` を提示する。入力自体が不正な場合は上記の `ok: false` / `issues[]` を返す。
  - `summary` … `projectEnd` の before→after、スケジュールが動くタスク数、
    `newlyCritical`/`noLongerCritical`、`snapshotName`、`rescheduleConverged`（`--reschedule` 時のみ。
    `false` なら書き戻した開始日と平準化後の表示の一致を確認できていないので、その旨をレポートに書き、
    `proposed` で `plan --reschedule` をもう一度実行する）
  - `summary.versionHistoryLoss` … 提案JSONで元ファイルを置き換えると過去の履歴が失われる場合だけ付く。
    `omitted` は提案に含まれない履歴の件数、`losingRestore` は同じIDで比較専用になる履歴の件数。
    ブラウザーでの読み込みでは、提案に含まれない履歴がそのブラウザー内に残る場合がある。
  - `scheduleChanges[]` … タスクごとの before→after（`schedStart`/`schedFinish`/`critical`/`shiftWorkdays`）
  - `startDateChanges[]` … `--reschedule` 時の `startDate` 書き戻し一覧
  - `sprintConflicts` / `levelWarnings` / `dependencyIssues` … before/after
  - `proposed` … 保存すべき完全なプロジェクトJSON。`versions[]` の先頭に「調整前」スナップショットを
    追加済み、`tasks[]` はモードに応じて書き戻し済み、`levelingOn` は指定値。

### `explain <file> --task <taskId>`
1タスクの ES/EF/LS/LF・フロート・クリティカル、拘束している先行タスク、スプリントフロア、
ピン留めの有無と理由、日別割当（`allocation`）、そのタスクに関する `dependencyIssues` を返す。
「なぜこの日程になるのか」の説明に使う。`allocation` は `days`（日別の割当量）・`allocatedDays`・
`idleSegments`（期間内で稼働上限により割当がなかった稼働日の区間。`reason` は `weekly`/`monthly`＝
週次・月次上限に到達、`daily`＝`taskNames` の他タスクでその日が埋まっている）・`overCapacity`
（稼働上限内に割り当てきれず上限超過のまま）を持つ。平準化 OFF では開始日からの連続配分になる。

## 標準ワークフロー（保存を伴う調整）

1. **現状把握**: `validate` を実行し、`ok: false` または `valid: false` なら理由と `issues[]`（ある場合）を提示して先に解消する。検証成功後に `recalc` で日程を確認する。
2. **平準化条件の確認**（下記「平準化の扱い」）。
3. **編集**: ユーザー依頼の変更を、元ファイルのコピー（`<file>.edited.json` など作業用パス）に適用する。
   - 元ファイルは変更しない。
4. **プラン生成**: `node <CLI> plan <元ファイル> <editedファイル> [--reschedule] [--leveling …]`
   - `ok: false` なら `error` と `issues[]`（ある場合）を提示し、対象ファイルの入力を修正する。
   - `blocked: true` なら `reason` と `integrityIssues` を提示して 3 に戻る。`proposed` が無い場合は保存へ進まない。
5. **レポート提示**: `summary` / `scheduleChanges` / `sprintConflicts` / `levelWarnings` / `dependencyIssues` を
   日本語の表・箇条書きに整形してユーザーに見せる。最低限、次を必ず含める:
   - 依頼した編集の内容
   - 完了予定日（`projectEnd`）の before → after
   - 開始日・終了日が動くタスク（WBS番号／名前／before→after／増減日数）
   - クリティカルパスに入った／外れたタスク
   - 新たに発生するスプリント矛盾・平準化警告・依存関係の矛盾（`dependencyIssues.after` にあって `before` に無いもの）
   - 「`versions[]` に『調整前』スナップショット（名前）を1件追加する」旨
6. **保存可否の確認**: `AskUserQuestion` で「この内容で保存しますか？」と尋ねる。
7. **保存**:
   - はい → `plan` の `proposed` を、`Write` ツールで**元のファイルパスへ上書き保存**する
     （2スペースインデントのJSON）。ツール許可プロンプトが最終ゲートになる。
   - いいえ → 何もしない。作業用 `edited.json` は削除してよい。
8. Web アプリに関連付け済みなら「アプリをリロードすると反映されます」、未関連付けなら
   「アプリの『読み込み』で取り込んでください」と伝える。

**このワークフローを飛ばして保存しないこと。** CLI は書き込み機能を持たないので、
`proposed` を `Write` する前に必ずレポート提示と確認を挟む。

## 平準化の扱い

- `plan` / `recalc` の `--leveling` 既定は `auto` = JSON の `levelingOn` に従う。
- 依頼がリソース競合に関係する場合（「担当者がかぶらないように」「◯◯さんの負荷」等）は、
  現在の `levelingOn` をユーザーに伝えて ON にするか確認する。ON にするなら `--leveling on` を渡し、
  `proposed.levelingOn` も `true` になる。
- 依頼がリソースに無関係なら確認は不要。現在値のまま進め、レポートに「平準化 ON/OFF で計算」と一言添える。
- 平準化 ON では、担当者の空き容量（日次1人日・週次・月次の上限の残り）に応じて工数を早い日から
  日別に割り当てる。上限に達した日は割当なしのまま挟み、**タスクの期間（終了日）を延長する**
  （工数 `duration` は変えない。中断は一律に許可され、タスク単位の設定は無い）。延長後の終了日は
  後続タスク・グループの日程・スプリント矛盾の判定にそのまま反映される。上限値 `0`・未設定は上限なし。
  「なぜ終了日が遅いのか」を説明するときは `explain` の `allocation.idleSegments` を使う
  （週次上限で「月・火に作業する」のは早い日から割り当てた計画上の仮定であり、休みではない点に注意）。
- 着手済み（`progress > 0`）のタスクは開始日に固定したまま、工数の全量を開始日から稼働上限内で
  割り当てる（他タスクと同じ日に二重に割り当てない）。そのため、優先度の高い未着手タスクの追加・変更で
  着手済みタスクの終了日が延びることがある。
- **平準化後の日付は `startDate` に焼き込まれない**（`--reschedule` を付けた場合を除く）。
  平準化は毎回再計算される表示で、確定させたいスケジュールは `versions[]` スナップショットが担う
  （`plan` が自動で1件積む）。`--reschedule` かつ平準化 ON のときだけは、書き戻し後に着手済みへ
  したタスクが表示位置を維持できるよう、平準化後の配置日を `startDate` に書き戻す。

## ユースケース別の編集方針

### 「このタスクを N 日/週 後ろ倒しして、依存タスクを自動調整して」
- 対象タスクの `startDate` を後ろへずらす。
- 依存タスクもカスケードさせたい場合は、対象タスクの後続（推移的）の `startDate` を
  クリア（キー削除）して依存関係から流れるようにするか、`plan --reschedule` を使う。
- `--reschedule` は全タスクの余裕を詰めるため影響範囲が広い。まず既定モードで影響を見せ、
  「もっと前倒しで詰めてよいか」を確認してから `--reschedule` を検討する。

### 「担当者の割り当てが重ならないように」
- `--leveling on` で `plan`。`levelWarnings`（稼働上限内に割り当てきれなかったタスク）、
  `dependencyIssues.after` の `fixed-milestone-overrun`（固定マイルストーン期日超過）と
  `after` の `projectEnd` を必ず提示。必要なら担当者（`assigneeId`）の再割り当ても提案。

### 「着手済みの遅れを踏まえてスケジュールを引き直して」
- `progress > 0` のタスクは `startDate` に固定される（自動では動かない）。
- 実績に合わせるには、着手済みタスクの `startDate` を実際の開始日へ更新する／
  遅延分を `duration` に上乗せする／未着手タスクの `startDate` を基準日以降へ前進させる、
  のいずれをやるかユーザーに確認してから編集する。
- そのうえで `plan`（必要なら `--reschedule`）で後続への波及を見せる。

### 「年末年始を休みにして」「この土曜は稼働日にして」（非稼働日カレンダー）
- `edited.json` の `calendarExceptions[]` に行を追加する。
  休日は `{ date, type: "holiday", name }`、稼働日は `{ date, type: "workday", name }`。
- 連続期間（年末年始など）は各日を1行ずつ列挙する（土日は元々非稼働なので省いてよい）。
- `plan` で全タスクへの波及（`scheduleChanges`・`projectEnd`）を提示してから保存する。

### 「このマイルストーンを固定にしたら？」（what-if）
- `edited.json` で `milestoneMode: "fixed"` ＋ `fixedDate` を設定し、`plan` で影響を提示。
- 保存せず比較だけで済むことも多い。ユーザーが確定を望むまで `Write` しない。

## 注意

- `project_scheduler.html` は編集しない（ビルド成果物）。触るのは保存JSONのみ。
- `proposed` をそのまま保存すること（`versions[]` スナップショットや `exportedAt` を削らない）。
- 大きな構造変更（タスクの大量追加・階層再編）を伴う場合は、先に `validate` で
  `edited.json` の整合性を確認してから `plan` する。


## 繰り返しタスク

繰り返し対応の仕様は `docs/recurring-tasks.md` を参照する。タスク1件がシリーズで、`recurrence` と `occurrenceOverrides` を分離して保持する。各回は元の予定日を識別子とし、日程変更後も元の日付キーを変更しない。自動調整でシリーズ開始日や各回の固定日程を変更しない。特定回への依存は `{id: seriesId, occurrenceDate: originalDate, type, lag}`。対象外になった修正や依存は削除・他の回へ付け替えず、警告として確認する。

`explain <file> --task <seriesId> --occurrence YYYY-MM-DD` は対象期間内の1回の日程・先行条件を説明する。`--occurrence` は元の予定日で指定し、省略するとシリーズ全体と各回一覧を返す。`recalc` はシリーズ行に `occurrences` と `recurrenceMetadata` を含める。`plan` は集約された開始・終了が変わらない各回の変更も `scheduleChanges[].occurrences` へ出す。上限打ち切り・生成回なし・特定回の参照欠落を成功扱いせず利用者に伝える。
