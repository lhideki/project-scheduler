[Default](README.md) | [English](README.en.md) | [日本語](README.ja.md)

# Project Scheduler

> A local-first WBS/Gantt planning sandbox with dependency-aware scheduling, CPM, resource leveling, milestones, and sprints. It runs from a single HTML file.

依存関係・マイルストーン・スプリント・担当者の稼働上限を考慮して日程を自動計算できる、ローカル完結のWBS / ガント計画ツールです。サーバーやアカウント登録は不要で、`project_scheduler.html`をブラウザで開くだけで使えます。

[Live Demo](https://lhideki.github.io/project-scheduler/ja/) | [配布用HTML](project_scheduler.html) | [機能紹介](https://www.inoue-kobo.com/webservice/project-scheduler/) | [実践チュートリアル](https://www.inoue-kobo.com/webservice/tutorial-project-scheduler/) | [JSON形式](docs/json-format.md)

![WBS / ガント](docs/images/wbs-gantt.png)

## 紹介動画（76秒）

https://github.com/user-attachments/assets/58b1fbd3-8978-463e-85b8-02a540855d73

自動スケジューリング、期日チェックとクリティカルパス、リソース平準化、バージョン比較、共有用HTML、AIエージェント向けSkillまでを、ナレーション付きで紹介します（[英語版](https://github.com/user-attachments/assets/fd70a613-9e62-4203-bf5f-693c0b4662b5)・[MP4ファイル](docs/videos/project-scheduler-intro-ja.mp4)）。

## このツールの位置付け

Project Schedulerは、JiraやBacklogなどの共同管理ツールを置き換えるものではありません。タスクを登録する前や計画を変更するときに、依存関係、固定期日、担当者の競合を踏まえた日程案を手元で試算するための計画シミュレーターです。

- 見積もりや依存関係を変更し、後続タスクへの影響を自動計算できます。
- クリティカルパスと余裕日数を確認し、遅延の影響が大きいタスクを把握できます。
- 担当者の稼働上限を考慮し、同時期の割り当て過多を調整できます。
- 入力内容を外部サービスへ登録せず、通常のブラウザ内に保存できます。

## 3分で試す

1. [Live Demo](https://lhideki.github.io/project-scheduler/ja/)を開きます。
2. 最初から表示されるサンプルWBSで「基本設計」の工数を`6`から`10`へ変更します。
3. 画面右上の「自動スケジューリング実行」を押します。
4. 後続タスクの日程、完了予定日、クリティカルパスが変化することを確認します。

Safari 16.4以上、Chrome/Edge 111以上、Firefox 128以上をご利用ください（Tailwind CSS 4の最低対応バージョン）。それより古いブラウザには対応しません。

ビルドやインストールは不要です。オフラインで利用する場合は、[project_scheduler.html](project_scheduler.html)を開き、GitHub画面右上の「Download raw file」からダウンロードしてブラウザで開きます。

別の端末やLive Demoとダウンロード版の間で計画を移す場合は、画面上部の「書き出し」でJSONファイルを保存し、移行先で「読み込み」を実行します。

### Live Demoの表示言語

Live Demoは、表示言語の異なる3つのページで公開しています。

| ページ | URL | 画面の表示言語 |
| --- | --- | --- |
| Default | https://lhideki.github.io/project-scheduler/ | 保存済みの選択。未選択ならブラウザの言語設定 |
| 日本語 | https://lhideki.github.io/project-scheduler/ja/ | 常に日本語で開きます |
| 英語 | https://lhideki.github.io/project-scheduler/en/ | 常に英語で開きます |

日本語・英語のページは、以前に別の言語を選んでいても、そのページの言語で開きます。これらのページでヘッダーから言語を切り替えると、アドレスも切り替えた言語のページに変わるため、再読み込みやブックマークでも選んだ言語で開きます。

3つのページは同じサイトから公開しているため、ブラウザに保存した計画を共有します。ページを移っても、同じプロジェクトが別の言語で表示されます。

## 主な機能

- アウトライン形式でWBSを編集し、稼働日カレンダー(土日・日本の祝日を考慮)に基づくガントチャートを表示します。
- 矢印キーによるセル移動、セル・行単位のコピー＆ペースト、タスク編集のUndo / Redoに対応しています。連続入力はEnterやフォーカス移動で確定した1セルを1操作として戻せます。同じセルでも確定後の再編集は別の履歴になります。
- 「カレンダー編集」タブで、会社独自の休日や休日出勤などの稼働日を指定し、土日・祝日の扱いを上書きできます。
- ガントチャートは日・週・月単位でズームでき、タスクバー内の非稼働日の網掛け、進捗基準日を指定できる稲妻線(進捗線)、バーのホバーやキーボードフォーカスで表示するツールチップに対応しています。
- FS / SS / FF / SFの4種類の依存関係と、リード / ラグ(前後にずらす日数)を設定できます。
- CPM(クリティカルパス法)により、フロートとクリティカルパスを自動計算して可視化します。
- マイルストーンは「柔軟(依存関係から順算)」「固定(期日から逆算)」の2モードを切り替えられます。
- 担当者の週次・月次の稼働上限を考慮した自動リソース平準化に対応しています。工数は担当者の空き容量に応じて早い日から日別に割り当て、上限に達した日を挟んでタスクの期間を延長します。期間内の割当のない日はガントチャートで網掛け表示し、ツールチップで理由を確認できます。
- 「リソース」タブで、担当者ごとの週単位の負荷と稼働上限を確認できます。
- 開始日・終了日・テーマを持つスプリントを定義し、1タスクへ複数のスプリントを割り当てられます。
- スプリント期間と計算後の日程に矛盾がある場合は、アラートで確認できます。
- 依存入力に不明なWBS番号や書式エラーがある場合は、文字列と理由を表示し、すべて修正するまで確定済みの依存関係を保持します。自動スケジューリング後は、開始日を変更したタスク件数と残る制約違反を結果パネルで確認できます。
- 依存関係の矛盾(グループを介したものを含む循環参照、依存関係の条件を満たさない開始日、固定マイルストーンの期日超過、削除済みタスクへの依存)を、WBS表とガントチャートで警告します。
- タスクの依存関係をネットワーク図(PERT図)で確認できます。
- 計算済みの日程をMermaid形式のガントチャートとしてコピーしたり、ガントチャートの表示範囲をPNG画像としてコピーしたりできます。PNGには階層付きのコンパクトなタスク名一覧も含まれ、現在のスクロール位置・グループの折りたたみ・バージョン比較の行に揃います。一覧幅は180〜280pxに抑え、名前は元の行高のまま最大2行に折り返し、収まらない分は末尾を省略します。深い階層には深さ番号を併記し、編集列や新規タスク行は含めません。コピーとダウンロードへの切り替えで同じ画像を使い、計画データは変更しません。
- 任意のタイミングでスナップショットを保存し、複数バージョンの比較や、保存時のリソース平準化設定を含む過去の状態への復元ができます。復元時はタスクの Undo/Redo 履歴をリセットします。平準化設定が無い古いフルスナップショットは現在の設定を維持するため、再計算後の日程が保存済みの比較表示と異なる場合があります。
- プロジェクト全体(タスク・担当者・スプリント・カレンダーの例外指定・リソース平準化の設定・バージョン履歴)をJSONファイルとして書き出し・読み込みできます。
- ヘッダーで画面の表示言語を日本語・英語から切り替えられます。初回はブラウザの言語設定に合わせ、選んだ言語はブラウザに保存します（プロジェクトのJSONには含めません）。Live Demoには、常に日本語・英語で開くページもあります（[Live Demoの表示言語](#live-demoの表示言語)参照）。サンプルデータと祝日名は日本語のままです。
- 現在の計画を埋め込んだ共有用HTMLを書き出せます([詳細](#共有用htmlで計画を渡す))。
- Claude Code 向けの Skill を同梱し、AIエージェントに保存JSONを直接調整させられます([詳細](#aiエージェントでスケジュールを調整する))。

<details>
<summary>その他の画面を見る</summary>

### バージョン比較

**同じ計画の履歴**を比較します。WBS / ガントの基準行・バー・日数差分・PNGと「バージョン」タブでは、タスクIDで照合します。並べ替えや階層移動、改名の後も同じタスクを追跡できます。WBS番号や名前が同じでも、IDが違えば照合しません。WBS番号がない旧版の履歴でも、同じIDの日程があれば比較できます。

繰り返しはシリーズIDと元の発生日で照合し、日程変更やスキップ後も同じ回を追跡します。一部の回だけが一致する場合は、WBSに一致した回数を表示し、シリーズ全体の日数差は表示しません。現在の各回にポインターを合わせるかフォーカスすると、その回の比較結果を確認できます。照合できない行は「比較対象なし」と表示します。

通常のJSON読み込みでは手元にだけある履歴も残ります。別計画で同じIDが使われる場合があり、履歴がどの計画に由来するかは自動判定できないため、同じ計画の履歴を選んでください。

![バージョン比較](docs/images/compare-version.png)

### ネットワーク図

![ネットワーク図](docs/images/network.png)

### スプリント定義

![スプリント定義](docs/images/define-sprint.png)

</details>

## プロジェクト名

ヘッダーの名前を押すと設定・変更でき、適用または取消を選べます（Enter / Escapeにも対応）。名前はヘッダーとブラウザのタブに表示します。空欄は選択した言語の「無題のプロジェクト」と表示し、その既定表示名自体は保存しません。

名前は、タスク0件の場合もブラウザ保存、JSON、連携JSON、共有HTML、CLIの提案JSONで保持します。日程バージョンを復元しても現在の名前は維持します。名前の変更で既存のファイル名、`schedule`の関連付け、保存先は変わらず、別の保存枠も増えません。同名を付けることもできます。

新規ダウンロード時の既定ファイル名は、適用済みのプロジェクト名を使った`プロジェクト名_YYYY-MM-DD.json`、`プロジェクト名-share_YYYY-MM-DD.html`、`プロジェクト名-gantt_YYYY-MM-DD.png`（PNGのクリップボードコピーに非対応、または失敗した場合）です。ファイル名に使えない文字は置換し、制御文字は除去、長い名前は短縮しますが、保存されたプロジェクト名は変更しません。空欄や利用できる文字がない名前では従来の既定名（`project-scheduler_…`、`project-scheduler-share_…`、`gantt_…`）を使います。ブラウザの保存ダイアログが有効な場合は、そこでファイル名を変更できます。

名前のない既存の`schemaVersion: 1` JSONも読み込めます。名前対応前のHTML・CLIでは、再書き出し時に`projectName`が失われ、旧Schemaでも検証に失敗するため、対応版のHTML・CLIを組み合わせて使用してください。[読み込み検証と互換性](docs/import-validation.md)も参照してください。

## データの保存

通常のブラウザで開いた場合、入力内容はそのブラウザの`localStorage`へ自動保存されます(変更後、約0.8秒で保存)。データはブラウザと端末に閉じており、他の端末やブラウザとは自動共有されません。

タブが非表示になるときやページを離れるときは、保存待ちの変更をすぐに保存し始めます。保存中や失敗時にはブラウザがページを離れるか確認することがあります。「このブラウザに保存済み」と表示されるまで待つか、JSONへ退避してから閉じてください。ブラウザの強制終了などで保存が中断されることもあります。

ブラウザのプライベートモードやサイトデータの削除によって消える場合があるため、重要なデータは「書き出し」から定期的にJSONファイルへバックアップしてください。

ブラウザに保存する計画は、1つのタブで編集してください。別のタブで計画や履歴が変更されたことを検出すると、古いタブの自動保存を停止します。古いタブで「JSONへ退避」してから、再読み込みして保存内容を確認してください。2つのタブの編集は自動で統合されません。

HTMLファイルを直接開くと、ブラウザによってはタブ間や再読み込みの前後で保存内容が異なる場合があります。対応ブラウザでは、同じファイルを開いた別のタブに変更があったことだけを端末内で通知します。計画の内容は通知に含みません。1つのタブで作業し、重要な変更は閉じる前にJSONに書き出してください。

ヘッダー下には「未保存・保存待ち」「このブラウザに保存済み」「保存できませんでした」を表示します。「保存済み」は最新の計画とバージョン履歴の両方の書き込み成功を表します。保存失敗時も編集内容は画面内に残るため、閉じる前に「JSONへ退避」するか、「保存を再試行」してください。追加したバージョンも、まず画面内に保持してから同じ保存状態で永続化を確認できます。連携JSON・共有HTMLでは自動保存の対象外であることを表示します。

タスク0件の計画も、担当者・スプリント・カレンダー例外・平準化設定とともに復元します。保存データを読み取れない、または検証に失敗した場合は、上書きを防ぐため自動保存を停止します。再試行時は、現在の画面の内容で置き換えてよいか確認します。

JSON読み込みでは、現在の計画を置き換える確認の前に、計画全体とバージョンスナップショットを検証します。構文エラーと内容エラーを区別し、修正箇所のパスを表示します。失敗・キャンセル時は現在の計画と履歴を変更しません。[読み込み検証と互換性](docs/import-validation.md)も参照してください。


## 共有用HTMLで計画を渡す

「書き出し」メニューの「共有用HTML書き出し」を選ぶと、現在の計画を埋め込んだ1つのHTMLファイルをダウンロードできます。受け取った人はJSONファイルなしでブラウザから開き、書き出した時点の計画を確認できます。

共有用HTMLは、Live Demoの日本語・英語のページから書き出した場合も、配布用HTMLと同じく開いた人の言語設定に合わせて表示します。共有用HTMLでの変更は`localStorage`へ保存しません。開いた後に編集はできますが、再読み込みすると書き出した時点の状態に戻ります。変更を残す場合はJSONファイルとして書き出してください。

## 同期フォルダ内のJSONを表示する

Dropbox、Google Drive、OneDriveなどのクライアントで同期されたJSONは、`schedule` queryを付けたURLから関連付けて表示できます。queryの値はローカルファイルを直接開くパスではなく、ユーザーが選択したファイルをブラウザ内で識別するキーとして使います。

```text
project_scheduler.html?schedule=%2FUsers%2Ftaro%2FDropbox%2Fschedules%2Fproject-a.json
```

1. 利用者ごとのローカルパスをURLエンコードし、`schedule` queryへ指定します。
2. 初回表示時に「JSONを選択」を押し、queryに対応するローカルJSONを選択します。
3. File System Access APIに対応したブラウザでは、ファイルへの関連付けをIndexedDBへ保存します。次回以降は権限が維持されていれば同じURLから自動で読み込みます。
4. 同期後の内容を開き直す場合は「最新版を再読込」を押します。

連携JSONの表示中は、画面上での変更を`localStorage`へ自動保存しません。File System Access APIに対応していないブラウザや権限が失効した場合は、JSONの再選択が必要です。HTTP(S)で配信されたURLに実際のローカルパスを含めるとアクセスログ等へ残る可能性があるため、パスを秘匿したい場合はプロジェクト名などの論理キーを指定してください。

## AIエージェントでスケジュールを調整する

Claude Code 向けの Skill「schedule-adjust」を同梱しています。保存JSON（`schemaVersion: 1`）を
読み書きして、「このタスクを2週間後ろ倒しして依存タスクを自動調整」「担当者がかぶらないように平準化」
「着手済みの遅延を踏まえて引き直す」といった依頼を、画面操作なしで処理できます。

CPM再計算・リソース平準化・整合性チェック・変更影響レポートは同梱のCLI（`.claude/skills/schedule-adjust/cli.mjs`、
Node 18以上・追加インストール不要）が担当します。**CLIはJSONファイルを書き換えません。** Skillは
「変更内容のレポートを提示 → 保存してよいか確認 → 承認後に書き込み」の順で進めます。変更前の状態は
`versions[]` スナップショットへ自動保存され、アプリのバージョン比較・復元で参照できます。

### 進捗率から残工数を見積もる

同梱の [schedule-forecast](.claude/skills/schedule-forecast/SKILL.md) に進捗率を記録した日を伝えると、
現在のペースで必要な工数を試算できます。次の読み取り専用コマンドでも確認できます。

```shell
node .claude/skills/schedule-adjust/cli.mjs forecast plan.json --as-of 2026-09-08
```

たとえば6稼働日で進捗30%なら、毎稼働日に1人日ずつ一定のペースで進むと仮定し、総20人日、残り14人日と見積もります。
開始日と基準日を含めて稼働日を数え、日本の祝日と計画のカレンダー例外を反映します。
兼務や中断がある場合は実際の稼働を確認してください。延長を提案するときは、既存の `plan` で後続作業と固定マイルストーンへの影響を示し、保存前に承認を求めます。

### 導入

Claude Code でこのリポジトリを開くと、`.claude/skills/` のプロジェクトSkillが使えます。
工数の試算には `/schedule-forecast plan.json の工数を2026-09-08時点の進捗で試算して`、
日程変更の検討には `/schedule-adjust` を使います。

ほかのプロジェクトでも使う場合は、プラグインをインストールします。

```shell
/plugin marketplace add lhideki/project-scheduler
/plugin install schedule-adjust@project-scheduler
```

プラグインを有効にした環境では、[プラグイン名を付けた形式](https://code.claude.com/docs/en/skills)で呼び出します。
工数の試算例は `/schedule-adjust:schedule-forecast plan.json の工数を2026-09-08時点の進捗で試算して` です。

### アプリとの往復

「同期フォルダ内のJSONを表示する」でローカルJSONを関連付けておくと、エージェントが編集したファイルを
アプリの「最新版を再読込」で取り込めます。関連付けていない場合は、書き出したJSONを編集してもらい、
「読み込み」で取り込みます。

### Backlogと同期する

同じプラグインに、保存JSONと[Backlog](https://backlog.com/)のプロジェクトを同期するSkill「backlog-sync」も同梱しています。
Backlog公式CLIの[`bee`](https://github.com/nulab/bee)を使うため、事前に`bee` 1.1以上をインストールして認証してください
(`npm i -g @nulab/bee`の後に`bee auth login`)。

- **Scheduler → Backlog**: 計画から課題を作成・更新します。計算済みの開始日・期限日は`schedule-adjust`の`recalc`で求めるため、JSON形式は変わりません。
- **Backlog → Scheduler**: 課題の状態を`progress`へ取り込み、`schedule-adjust`に引き継いで日程を引き直し、保存します。

同期の設定とタスク・課題の対応表は、保存JSONの隣に置くサイドカーファイル(`<file>.backlog.json`)に保持し、
Project SchedulerのJSONスキーマ自体は変更しません。Backlogへ書き込む前に必ず差分を提示して承認を求め、
課題を自動で削除することはありません。対応表のテンプレートは`.claude/skills/backlog-sync/`を参照してください。

## JSON書き出し形式

JSON形式のフィールド、型、必須項目は[JSON形式ドキュメント](docs/json-format.md)にまとめています。この文書はコード内のJSON Schemaから自動生成されます。

インポートは現行の`schemaVersion: 1`形式のみ受け付けます。異なるスキーマバージョンの変換は行いません。後から追加された任意項目のないschemaVersion: 1 JSONは引き続き受け付けます。

## 開発・再ビルド

`project_scheduler.html`は、`src/entry.jsx`を起点にReact製のソースを[esbuild](https://esbuild.github.io/)でバンドルし、[Tailwind CSS](https://tailwindcss.com/)のスタイルとともに1つのHTMLへ埋め込んだビルド成果物です。手で直接編集せず、ソースを変更した後に再生成してください。

`master`ブランチへpushすると、GitHub Actionsがテストとビルドを実行し、生成したHTMLをGitHub Pagesの[Live Demo](https://lhideki.github.io/project-scheduler/ja/)へDefault・日本語・英語の3ページとして公開します。Pull Requestでも同じテストとビルドを実行し、生成物が最新でなければ失敗します。

Tailwind CSS 4は専用の`@tailwindcss/cli`パッケージを使います。`src/input.css`でJSXだけを明示的に走査し、`src/theme.css`で既存の配色・フォントを維持します。CLIと本体のバージョンをそろえ、CSS変更時も単一HTMLを再生成してください。

### 必要環境

- 開発・テストにはNode.js `^20.19.0 || ^22.12.0 || >=24.0.0`(20.19以上の20.x、22.12以上の22.x、または24以上)が必要です。Node.js 21・23は対象外です。これはVitest 4とVite 8の両方が対応する範囲です。GitHub ActionsではNode.js 24を使用しています。
- 同梱のSkill用CLI(`cli.mjs`)自体はNode.js 18以上で動作します。

### セットアップと確認

```bash
npm install
npm run test
npm run build
npx playwright install --with-deps chromium
npm run test:browser
```

ブラウザテストはビルド済みのHTMLをChromiumで検証し、ローカルサーバーを`127.0.0.1:4173`で起動します。PRのCIでも実行し、画面画像・失敗時のトレース・HTMLレポートを`browser-evidence-<commit>`に保存します。詳しくは[検証手順](docs/import-validation.md#verification)を参照してください。

`npm run build`は次の6ステップを順に実行します。

| コマンド | 内容 |
| --- | --- |
| `npm run build:js` | `src/entry.jsx`をバンドル・minifyし、`dist/bundle.js`を生成します。 |
| `npm run build:css` | `src/input.css`から`dist/output.css`を生成します。 |
| `npm run build:html` | JavaScriptとCSSを`template.html`へ差し込み、`project_scheduler.html`を生成します。 |
| `npm run build:docs` | コード内のJSON Schemaから`docs/json-format.md`を生成します。 |
| `npm run build:agent` | `src/agent/cli.js`をバンドルし、Skill用の`.claude/skills/schedule-adjust/cli.mjs`を生成します。 |
| `npm run build:readme` | `README.en.md`から`README.md`を生成します。 |

`npm run build:pages`は、`project_scheduler.html`からLive Demoの3ページ（`_site/`の`index.html`・`ja/index.html`・`en/index.html`）を生成します。`npm run build`には含まれず、GitHub Actionsが公開前に実行します。`hreflang`のリンクに使う公開URLは、環境変数`PAGES_BASE_URL`で変更できます。

### READMEファイル

`README.en.md`（英語）と`README.ja.md`（日本語）は手で編集します。`README.md`は`npm run build:readme`で`README.en.md`から生成するファイルで、内容は同じですが、Live Demoのリンク先だけがDefaultのページです。`README.md`は直接編集しないでください。内容がずれていると`npm run test`が失敗します。

### 主なディレクトリ

```text
.
├── src/
│   ├── App.jsx              # 状態管理と画面全体の組み立て
│   ├── components/          # WBS / ガントなどのUIコンポーネント
│   ├── lib/                 # CPM、カレンダー、依存関係、JSON入出力などのロジックとテスト
│   ├── dom/                 # ポインタードラッグなどのDOMヘルパー
│   ├── agent/               # AIエージェント用SkillのCLI（src/lib/を再利用するNodeスクリプト）
│   ├── entry.jsx            # Reactアプリのエントリポイント
│   ├── input.css            # Tailwind CSSの入力ファイル
│   └── storage.js           # window.storageとlocalStorageの接続
├── scripts/                 # HTML・Live Demoのページ・README・JSON文書・Skill CLIの生成スクリプト
├── docs/                    # JSON文書とREADME用画像
├── .claude/skills/          # Claude Code 向け Skill（schedule-adjust、schedule-forecast、backlog-sync）
├── .claude-plugin/          # プラグインマーケットプレイス定義
├── template.html            # 配布用HTMLの雛形
└── project_scheduler.html   # ビルド済みの配布物
```

## 既知の制約

- 複数人での同時編集や、端末をまたいだ自動同期には対応していません。共有・引き継ぎにはJSONエクスポート / インポートを利用してください。
- 稼働日カレンダーの祝日計算は、日本の祝日をもとにした簡易実装です。個別の日付の補正や会社独自の休日は「カレンダー編集」タブで指定してください。
- Undo / Redoは直近100回のタスク操作が対象です。担当者・スプリント・カレンダーの変更は対象外です。入力欄内のCtrl/Cmd+Zはブラウザ標準の文字編集Undoを優先します。タスクのUndo / Redoにはツールバーを使うか、入力欄の外へフォーカスを移してください。バージョン復元時はタスク履歴をリセットします。

## フィードバック

不具合や改善案は[GitHub Issues](https://github.com/lhideki/project-scheduler/issues)へお寄せください。役に立った場合は、リポジトリへのStarで応援していただけると励みになります。

## ライセンス

[MIT License](LICENSE)

## 繰り返しタスク

日・週（曜日複数指定）・月単位の繰り返しに対応し、隔日・隔週・隔月、暦月初・暦月末を設定できます。1シリーズ1行のガント上で各回を個別に編集し、自動スケジューリングでは固定日程を動かさず依存・容量の矛盾を警告します。規則と元の日付をキーにした修正はJSON・ブラウザ保存・Undo/Redo・バージョン復元で保持します。終了日なしでも表示範囲と独立した有限の計算期間を使います。[仕様・上限・依存指定・JSON例](docs/recurring-tasks.md)を参照してください。
