# S09/S10 データ接続の監督予備調査

確認日: 2026-10-30 (Asia/Tokyo)。これは接続候補の事前確認であり、機能の完成報告ではない。

## 利用者と環境

- 利用者は既存の財務・過去構成データの契約について「契約なし」と回答済み。重ねて契約の有無を尋ねない。有料契約・新規アカウント作成は今回の範囲外。
- 既存環境にJ-Quants/EDINET/財務専用キーの設定名は見つからなかった。秘密値は読出し・記録していない。
- Marketplaceの既存権限調査では該当データサービスなし。検索カテゴリのdiscoverは未認証でログイン待機になり中止。新サービスは作成していない。

## SEC: 契約なしでも利用できる実接続候補

- [公式API仕様](https://www.sec.gov/search-filings/edgar-application-programming-interfaces): data.sec.govの閲覧APIは認証・APIキー不要。提出書類履歴と企業の標準XBRL項目をJSONで提供する。CORS非対応なのでサーバー境界を使う。
- [公式利用方針](https://www.sec.gov/about/webmaster-frequently-asked-questions): 政府作成内容とEDGAR公開提出書類は無料でアクセス・再利用できる。ロゴ等は別。
- [アクセス指針](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data): 宣言したUser-Agent、必要範囲だけの効率的取得、最大10リクエスト/秒。S09ではこれより十分低いレート、キャッシュ、タイムアウトを使う。本文書の確認は単一リクエスト。
- 監督の実取得: `https://data.sec.gov/api/xbrl/companyconcept/CIK0000320193/us-gaap/NetIncomeLoss.json`。User-Agentは `stock-analysis-local/0.1 (single-company development check)`。HTTP 200、Apple Inc.、CIK 320193、us-gaap/NetIncomeLoss、USD、338行、最大filed日2026-07-31。契約や個人メールアドレスを捏造していない。
- 最初の制限環境ではDNS解決失敗。認可済み公開読み取りとして環境外で再実行し成功。接続成功はこの1件のみで、S08連携・時点整合の検証はまだ。
- companyfactsは複数提出書類の値を集約する。同じ会計期間の再掲/訂正、年次と四半期、同一タグの複数通貨を区別する。framesの暦年集約を個別企業の同一会計期間とみなさない。
- submissionsの受付情報とfactsのaccessionを照合しても、提供元訂正・削除前の完全な履歴再現は保証しない。publishedAt不明は不明で保持し過去asOfへ適用しない。元書類の受付と公開時点の違いも確認する。
- EPSとNI/株式数は別の意味。期中平均株式数・希薄化後株式数を期末発行株式数へ置き換えない。分割基準・株式種類が不明ならS08の適用不可を維持し、利用者の仮定上書きは元観測を残す。
- 日本株の財務や当時の指数構成が取得できたことにはならない。S09で小さな米国企業集合への接続候補として扱い、実際のAPI実装と検証はS08受入れ後に行う。

## 日本株・過去構成

- [J-Quants v2](https://jpx-jquants.com/en/spec/migration-v1-v2)はx-api-key認証。既存文書のv1認証をそのまま使わない。
- [financial summary](https://jpx-jquants.com/en/spec/fin-summary)の金額は円、損益は累計。訂正開示とサービス側修復を区別する。配当・株式分割基準は一律と仮定しない。
- [master](https://jpx-jquants.com/en/spec/eq-master)の過去日付指定があっても、上場/廃止日・廃止一覧・企業再編の完全な履歴を提供するという意味ではない。非営業日指定は翌営業日の集合になる点に注意。
- [個人向け規約](https://jpx-jquants.com/ja/termsofservice?lang=ja)の私的利用権限を第三者向け表示権限へ拡張解釈しない。
- EDINETは[公式](https://disclosure2.edinet-fsa.go.jp/WEEK0010.aspx)と[開発者資料](https://disclosure2dl.edinet-fsa.go.jp/guide/static/disclosure/WZEK0110.html)を確認済み。v2は登録・キーが必要。
- 契約/権限がない取得は未接続として残し、CSV/JSONのクライアント内検証・取込と固定フィクスチャを完成させる。サンプルを実接続の証拠にしない。

## 追加の実取得と時点注意（2026-10-31）

SEC submissions/CIK0000320193.jsonもHTTP200。Apple/AAPL/SIC3571、2025年10-K accession0000320193-25-000079、filed2025-10-31、acceptanceDateTime2025-10-31T10:01:26Z、reportDate2025-09-27。2023年10-Kはfiled2023-11-03に対しaccepted2023-11-02T22:08:27Z。受付時刻と実際の公開時刻を同一視しない。公式アクセス指針は一部の夕刻受付を翌営業日に配信すると説明する。公表日しか保証できないならpublishedAtは不明のまま、保守的な利用可能日とその根拠を別属性で保持する設計をS09で検討する。正確な時刻を捏造してS08の知識時点ゲートを通さない。

## S10向け国内データの追加確認（2026-11-02）

- JPXの[上場廃止銘柄一覧](https://www.jpx.co.jp/listing/stocks/delisted/)では廃止日、理由などを確認でき、掲載期間に上限がある。[上場銘柄一覧](https://www.jpx.co.jp/markets/statistics-equities/misc/01.html)は現行の掲載内容や直近の廃止情報を案内する。掲載されていることと、過去の任意の日の指数構成や最終の交換対価まで判明することは別である。
- JPXの[サイト利用条件](https://www.jpx.co.jp/term-of-use/)には、許諾を例外として二次利用・再配信等について制限が記載される。今回の権限では掲載表を収集して製品へ同梱・自動配信しない。ユーザーが一次資料を確認できるリンクと、利用権限のある独自ファイルの端末内取込を区別する。[過去の市場データの公式案内](https://www.jpx.co.jp/markets/paid-info-equities/historical/)も参照。
- 日経の[指数ライセンス案内](https://indexes.nikkei.co.jp/nkave/license/)と[表示利用](https://indexes.nikkei.co.jp/nkave/license/display_usage.html)は指数利用や構成情報の取得経路を区別している。指数名や現在の銘柄コードを持つことから、過去の構成データの一括再配信権限を推定しない。
- これらはS10の予備調査。実際の収録期間、利用時点、終端の根拠と欠けている対価を別々に表示し、取込テストの成功を市場全体の時点データ取得成功と報告しない。
