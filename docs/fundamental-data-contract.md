# S09 財務・開示データ契約 v1

確認日: 2026-11-08。基点S08: `7af6ed1c98fa12d3369983b2bfb3f65c20dc3871`。S01共通型や価格修復を変更しない。S08のschema 1へoptionalな `observation.financialEvidence` を加える後方互換拡張。

## 接続と権限

利用者の既存契約は「契約なし」。新規有料契約、キー発行、外部アカウント新設は行っていない。既存キーの秘密値は読み出さず、既存資料にあるJ-Quants認証名だけを確認した。日本株J-Quants/EDINETは未接続。米国財務が取得できたことを日本株や時点構成へ拡張しない。

- [SEC公式API仕様](https://www.sec.gov/search-filings/edgar-application-programming-interfaces): data.sec.govの閲覧JSON APIは認証/キー不要。CORS非対応なのでサーバー境界で取得する。companyconceptは標準taxonomyかつ発行体全体に適用されるfactを集約し、単位ごとに配列を分ける。企業の独自タグを網羅しない。framesの暦年集約は使用しない。
- [SECアクセス指針](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data): 宣言したUser-Agent、必要範囲の効率的取得、最大10要求/秒。夕刻の受付は次営業日に配信される場合がある。受付後の訂正・削除もあり、完全な過去履歴を保証しない。
- [SEC利用/開発者FAQ](https://www.sec.gov/about/webmaster-frequently-asked-questions): 政府作成内容とEDGAR公開提出書類は無料でアクセス・再利用可能。ロゴや写真等は別。この機能は財務数値と提出書類へのリンクを表示する。受付から公開までの遅延は保証されず、最初の公開を示すtimestampはない。このため受付を公開に転用しない。

適正な宣言UAは `stock-analysis-local/0.1 (single-company development check)`。組織や個人の連絡先を捏造していない。現在の実装は単一プロセスの少数企業・開発用途。複数インスタンスへ本番拡張する場合は、全体レート制限と運用連絡先/配信権限の再確認が必要。本番反映は今回の範囲外。

## 取得境界と対象

- `GET /api/fundamentals?ticker=AAPL|MSFT`。AAPL=CIK0000320193、MSFT=CIK0000789019。他のticker/URL/CIK指定は400、自由URLを代理取得しない。
- サーバー `fundamental-data.server.ts` のみがsubmissionsと3個のcompanyconceptを取得。`fundamental-transport.ts` は低レート・容量・timeout境界。秘密/キーなし。価格は取得せず `/api/stock`、価格修復、ベンチマークを変更しない。
- `us-gaap/EarningsPerShareDiluted` USD/shares、`NetIncomeLoss` USD、`WeightedAverageNumberOfDilutedSharesOutstanding` shares。年次350〜371日（52/53週含む）の10-K/10-K/Aだけ。四半期、瞬間値、他通貨、異tag/CIK、不正日付/値は取り込まない。
- 1社1回最大4要求、同一プロセスで直列・開始間隔1100ms以上、各15秒・2,000,000bytes、redirect拒否、自動retryなし。同じ企業の同時要求は統合。成功/部分成功1時間、空の失敗は1分キャッシュ。cacheの取得日時は原観測のまま、応答にcachedを別表示。プロセス再起動で消える。
- 複数タグの一部失敗はissuesへ。保持上限300観測、最新会計期末/提出日順。received/excluded/truncatedで被覆を開示し、欠損を0にしない。submissionsはrecentだけで追加ファイルを大量巡回しない。古いaccessionの受付未照合はnull。完全な訂正前/削除前履歴なしを常時表示。

## 意味・原数値と改訂

`ValuationField` の金融観測には原数値/単位、CIK/ticker/発行体名、metric、会計開始/終了/日数、form/accession/filedDate/acceptedAt、原API URL、提出書類URL、license、revision/historyCompleteを保持する。

| 指標 | 原単位 | S08の値/単位 | 注意 |
|---|---|---|---|
| 希薄化後EPS | USD/shares | 同値、currency/share | NI/Sと同一と断定しない。分子調整・丸め差がある |
| 純利益NI | USD | 原値÷1,000,000、million-currency | 発行体全体の標準タグ。持分/株式種類は別途確認 |
| 希薄化後期中加重平均株式数S | shares | 原値÷1,000,000、million-shares | 期末発行済株式数に置き換えない。E=NI/SはUSD/株 |

US-GAAPはtaxonomyに由来。SEC応答だけで連結/単体、株式種類、分割基準を確定しないのでnull。価格は配当調整なしのUSD/株を利用者が明示する仮定で、実市場価格を自動取得した値ではない。

同じ会計期間の比較年度再掲・10-K/Aを個別accessionの観測として残す。`as-filed-or-represented`は初回値であるとの保証ではなく、取得時点の当該提出/再掲の値。`amendment`は10-K/A。revisionIdはaccessionで、サービス内部の訂正履歴IDではない。historyCompleteは常にfalse。

## 時点とS08ゲート

- fiscalPeriodEnd=会計期末、filedDate=提出日、acceptedAt=受付時刻、publishedAt=資料が最初に公開された時刻、retrievedAt=実際に取得した時刻。別属性。SECのpublishedAtはnullで保持する。
- 個別観測を利用するには期末/提出日≦予測起点、known publishedAt≦offset付き知識時点、知識時点の日付ラベル=予測起点。未来の値は自己仮定へコピーするUIでも拒否する。
- SECは公開不明かつ株式基準不足なので、取得成功でもobservedのままS08算出は不可。この限界を取得欄と結果で説明する。
- 手動補助は新しい同発行体の評価を明示作成する。価格/通貨/株式種類/分割基準/連結範囲の自己申告を要求し、既存JPYデモ/別発行体の値と結合しない。前の評価を一時退避し、戻せる。
- 公開不明の値を自己仮定にコピーできるのはretrievedAt≦知識時点だけ。これは「取得時点までには公開された」確認を使った現在以降の仮定であり、過去PITや実株価を証明しない。取得前の過去判断は独立した本人の手入力であり、自動コピーの対象外。
- 変更するとorigin=manualとなり、`overriddenObservation`に元値・元provenance（未知公開/単位/訂正/issuer含む）・理由/変更日時を保持。反復編集でも最初の観測を維持。S08で起点を変更したりJSONを復元しても、financialEvidenceの元期末/提出/公開/取得時点を再検査する。既存のgeneric手入力・schema1の挙動は維持。
- ファイルで既知の正当な公開日時・scope/share/splitが揃う観測は、observedのままS08算出できる。出典/権限は自己申告で未監査。変更後は元観測付き自己仮定。派生値と未知公開の既存S08ゲートを弱めない。

## ファイル・保存形式

ブラウザ内で先に検証し、本文を外部へ送らない。JSONは `FundamentalBundle={version:1,provider,retrievedAt,observations:ValuationField[],issues,coverage}`。CSVは発行体・指標・原数値・期間・提出・公開/取得・株式基準・出典・利用許諾を分けた24列の表。列順は `FUNDAMENTAL_CSV_COLUMNS`、架空テンプレートは `/templates/fundamental-observations.csv`。旧 `observation_json` 1列も読み取り互換を維持する。数値はrawValueの原単位で記入し、publishedAt等の不明値は空欄。CIKは先頭0を含む10桁文字列として表計算ソフトへ取り込む。余分な列、不正引用、必須欠落、型/単位/期間/発行体/出典URL/公開日時/利用権限の不正を拒否する。JSONはコンパクトに書き出し、CSVは観測単位（被覆/警告はJSONで保存）。出力も同じ文字/byte上限とparserで検証してから書き出す。上限外は書出しを明示拒否する。60万文字近傍・日本語/引用符付きの往復を固定検証する。固定の形式例は `app/lib/__tests__/fixtures/fundamental-fixtures.json`（架空・テスト用）。

観測ファイルは1.8MB、解析前60万UTF16文字、最大300観測。上限超過は既存評価を保持して拒否。S08設定JSONは従来の20万UTF16コード単位の上限を維持。UTF8ファイル上限を600,000bytes（1コード単位当たり最大3bytes）に揃え、貼付・ファイル・書出しで同じJSONを受理する。日本語出典が200KBを超える合法な設定を回帰検証する。schema/version/localStorageキーは変更しない。

## S05/R02への引継ぎ

機械点検可能な材料はmetricの年次EPS/NI/希薄化株数、valueと原単位、issuerCik/ticker、期間、accession/改訂、currency/scope/standard/share/split、公開/取得時刻、origin/overriddenObservation、issues/coverage。`validFundamentalField`で形と変換を検査、`fundamentalTimingIssue`で時点、`comparableFundamentals`で同指標/同期間/同単位/同範囲/同株式基準を検査する。未知scope等の比較はfalse。現段階は業種別比較画面やランキングを作らない。

同じ意味と期間長のNI/EPSの低下を利用者の事前閾値と照合する材料にはできるが、比較年度の再掲/訂正・分割を揃えない前年比を健全/悪化と断定しない。配当タグ・支払・予想配当・FCF/債務/配当余力は未取得なので、配当健全性は「未確認」。欠損/不明/時点不可を健全や0へ変換しない。S05の台帳との最終接続はR02。投資効果・前向き成績は未計測。

同じ完全識別の異なる原数値は拒否。同値の株数候補が複数なら出典・取得時点による明示選択が必要。ファイル順で値を決めない。

## 2026-11-11 独立点検後の厳密化

同じ法定提出に由来する財務について、`validValuationField`/`validFinancialObservation` と `financialSetIssue` を取込・S08設定復元・直接計算・配信前で共用する。

- 現用provenanceとoverride元は別々の深いコピー。financialEvidence付き自己仮定では両側の証拠が必須で、原指標・原数値/単位/変換、発行体、会計期間/基準、提出/改訂、URL/権限、公開/受付/取得を構造比較する。JSONキー順や同一instantのoffset表記差では不一致にしない。元証拠の片側欠落/矛盾を拒否する。
- 変更できるのはモデルの値と、理由を残した利用者のscope/shareClass/splitBasisの仮定。元の単位・通貨・会計期間・提出や時点はそのまま保持し、原EPSを株数へ付け替えたり前年原資料へ今年ラベルを付けられない。generic S08の純粋な手入力/既存由来には後方互換を維持する。
- 既知instantは受付≦公開≦取得（公開不明でも受付≦取得）。提出日はNYの公式暦日で、受領/既知公開のNY暦日と矛盾しないかを調べる。受付の日付を提出日と同一視せず、夕刻受付→翌日のfiledDateを許容する。filedDateから受付/公表の時計時刻を作らない。公開=知識cutoff・後日取得は有効、不明公開の自己仮定は取得=cutoffから有効。別タグにだけ既知の時刻があっても同じ法定提出の他の観測の取得と矛盾する場合は拒否し、不明属性自体は補完しない。
- 同一CIK/accessionのticker・form/filedDate/revision、両側既知の受付/公開が矛盾した資料を拒否する。10-K/Aとamendmentは一致必須。別accessionの再掲/訂正、別会計期間の観測を消さない。
- 完全識別（issuer/ticker/accession/metric/期間/単位/通貨/会計範囲/株式基準）が同じ異raw値はEPS/NI/株数とも行順によらず拒否する。同値重複は保持し、行番号・取得時点を付けて区別する。複数の同値株数候補はUIで出典/取得時点を見て明示選択し、その観測を設定へ保存する。
