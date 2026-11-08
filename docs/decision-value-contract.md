# 判断の共通契約 v1

実装は `app/lib/decision-context.ts` と `app/lib/analysis-evidence.ts`。S02/S07/S08が共有する最小契約であり、分布・方針・保存形式は後続で定義する。

## 入力・単位・URL

`DecisionContext` はversion:1、ticker、market、asOf、historicalRange、horizon、および任意のthesisStart、benchmark、lossThresholdを持つ。

| 属性 | 意味 |
|---|---|
| ticker / benchmark | 既存yahooSymbolFromTickerで正規化（4桁コードに.T補完）。benchmarkは条件のみ。この入口では比較しない。後続の取得はuseBenchmarkPrices()を使う |
| market | JP=Asia/Tokyo、US=America/New_York、UTC。銘柄に合う市場を利用者が選択する。tickerから取引所を保証しない。その他市場のUTC解釈は要確認 |
| asOf | 現地暦日YYYY-MM-DDを含む日末の判断。ただし現地今日の足は**閉場後も終日除外**する。未来判断日は拒否 |
| historicalRange | 1m/3m/6m/1y/2y/3y/5y/10y → 最大21/63/126/252/504/756/1260/2520観測本。「相当期間」で、暦月・暦年ではない |
| horizon | 仮説起点からの総検討期間H。1〜2520の整数、単位は観測営業日。asOfから追加する日数ではない |
| thesisStart | 任意の現地暦日。asOfより後・未来は禁止。未指定なら最終確定行を0日目とする |
| lossThreshold | 単純リターン比率[-1,0)。-0.05は-5%。未指定は不明で、0%にしない |

`parseDecisionContext(URLSearchParams,now?)` は `{ok:true,context}` または `{ok:false,errors}`。省略時は7203.T、日本、現地今日、10年相当、総検討10日。明示した空文字、不正日、未知版、対象キー重複は拒否する。別の未知キーは無視する。

`serializeDecisionContext(context)` はURLSearchParams。キーは `v,ticker,market,asOf,historicalRange,horizon,thesisStart,benchmark,lossThreshold`。`decisionHref(context,path="/decision")` で後続の個別URLにも同じ条件を渡せる。nowはテストで固定可能。

## 時点内の利用情報

`buildDecisionSnapshot(source:StockData,context,now?)` は入力・銘柄整合を検証し、失敗時は理由を返す。日足は/api/stock経由の取得層で修復済みのものを渡し、ここでは修復しない。

観測行の日付dᵢ、終値Cᵢ、判断日D、現地今日Tに対して、対象はdᵢ ≤ Dかつdᵢ < T、Cᵢが有限かつ正の行。日付不正は拒否し、判断窓内の日付重複・非昇順も拒否する。無効終値は件数を開示して除外し、0補完しない。判断窓より後の値・OHLC・順序は基礎情報に使わない。対象終値がなければエラーとし、未来の末尾値に戻らない。

- 休場日・欠損・取得末尾・当日除外でDの行がなければ、D以前の最新有効行を最終確定日とする。理由は価格だけで断定しない。
- historicalRangeの最大B本は、時点で切った有効行の末尾から選ぶ。
- APIは現在から最長10年を要求する。古いasOfの前に新たに10年分を取得する契約ではない。実取得範囲・本数、希望本数・使用本数、短縮の注意を明示する。
- 既知なのは最終確定日の終値まで。次の営業日の始値は未知。既知の終値で約定できるという意味でもない。
- 日数は有効終値の観測行の差。欠損と休場を識別する完全な取引所カレンダーではなく、欠損で本当の営業日数より短くなる可能性がある。残り期間の実際の到来日は予告しない。

## 起点・経過・残り

仮説起点は指定日以前の最新有効行iに寄せ、指定日と違う場合は通知する。未指定なら最終確定行jを起点にする。指定起点が取得済み有効履歴より前ならeffectiveThesisStart/elapsed/remainingは全てnull（不明）。0にしない。

`elapsed = j - i`、`remaining = max(horizon - elapsed,0)`。起点行は0日目。elapsed≥Hは期限到達であり、Hを自動延長しない。Hを超えた経過日数も保持する。起点が表示窓の外でも取得済み時点内の全履歴で数える。

例：表示履歴10年相当、総検討H=10、経過4観測日なら残り6日。表示履歴10年相当と総検討5日も別々に選べる。起点なしなら経過0日・残りH日。

## 戻り値・能力・品質の範囲

成功時は `{ok:true,basis,coverage,source}`。

- basis: eligiblePrices（時点内全有効行）、historyPrices（表示窓）、lastCompleteDate、lastClose、currency、effectiveThesisStart、elapsed、remaining、excludedInvalidClose、capabilities、notices。
- coverage: receivedStart/receivedEnd/receivedCount（取得全体）、requestedBars、shortHistory。
- source: StockDataそのもの。dataQualityを含め保持し、将来のmetadata拡張も落とさない。現行StockDataにはinstrument/capabilityフィールドが存在しない。

capabilities.close=trueは有効終値を扱えるという意味。openExecutionは投信コード、または全有効行が同値OHLCかつ出来高なしならunavailable。合成OHLCを真の始値としない。それ以外もunverifiedで、OHLC形状だけで本物の寄り・売買成立を保証しない。後続で約定可能性の点検が必要。

basisとcoverage/sourceは分ける。asOf以後の価格・末尾を改変してもbasis不変の固定テストを持つ。この保証は修復済み入力を受け取った切り出し後段に限定される。既存price-sanity自体は将来の復帰点や全期間の統計を利用するため、取得・修復全工程のpoint-in-time保証ではない。取得全体の品質報告・本数・末尾は変わりうる。DataQualityNoticeには現在の取得全体のdataQualityを渡し、当時の根拠と混ぜない。

日付の入力契約と配信行の日付の保証は別である。現行stock-sourceはサーバーlocal Dateで日付文字列を作り、取引所タイムゾーンmetadataをStockDataに出していない。選択市場による当日除外は受信した日付ラベルに適用する規則であり、そのラベルが取引所現地日と一致した保証ではない。JP/US/UTCと銘柄の整合も未検証。lastCompleteDateはこの保守的規則で使う最終行で、配信元の確定フラグではない。

取得層は失敗時にstale履歴を返す場合があり、fetchedAt・鮮度をStockDataへ出していない。ブラウザ受信時刻を配信時刻や最新保証とはしない。

価格修復・配当分割調整は現在の履歴に反映されている。過去の配信スナップショットや当時既知の調整値・情報集合そのものを再現する契約ではない。価格修復は既存取得層のrepairPriceGlitchesのみで、SANITIZER_VERSIONは変更しない。

## 比較条件と根拠

CohortSpecはid/kind/unit/definition。kindはsame-instrument-history（同銘柄の過去）、same-time-cross-section（同時点の横断）、similar-past（似た過去局面）を区別する。Provenanceはsource、任意のretrievedAt/compositionAsOf/dataQuality、limitations。型の存在を取得済みという意味にせず、比較の単位・構成時点・由来・制約を実データから埋める。

AnalysisEvidence.methodはdescriptive（記述）、model-assumption（モデル仮定）、time-separated-validation（時系列分離検証）、forward-record（前向き記録）。statement/limitationsは必須。period/settingsId/modelVersion/sample/comparison/performanceは根拠がある場合だけ渡す。

performanceは方式と独立した属性で、unmeasured/favorable/unfavorable/mixed/inconclusive。検証方式の存在を好成績に置き換えない。sample.count=0は0件として表示し、未指定とは分ける。

EvidenceSummaryは渡された項目だけ出し、欠けた検証・モデル版・成績を生成しない。NdayMoveでは①事後分布にだけ接続し、実期間・条件・H日完了イベント数・無条件比較・依存/打ち切り/探索の限界を示す。時系列分離済みや前向き有効性のラベルを付けない。

## 入口・後続との境界

/decisionは入力・URL復元・実取得データの時点切り出しと範囲確認を提供する。未実装ルートのタブやリンクは作らない。既存詳細分析へのリンクはtickerのみを渡し、判断日等が連動しないと表示する。

後続S02/S07/S08はこの契約から分岐し、自分のURLへdecisionHrefで条件を渡し、独自計算・解説・必要な保存を実装する。口座・実残高・実取引・ウォッチリストは必須でない。
