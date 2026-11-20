# 判断の共通契約 v1

実装は `app/lib/decision-context.ts` と `app/lib/analysis-evidence.ts`。S02/S07/S08が共有する条件と、R01で確認する分布・方針・凍結対象を定める。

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

短期分析の画面は同じ判断条件で移動できる。長期資金計画と価値評価では各分析の単位を使う。口座・実残高・実取引・ウォッチリストは必須でない。

## R01で確定する比較と記録の境界

入口、母集団、経路、方針比較は同じ `DecisionContext` を使う。S02で選んだ表示条件（`mode/indicator/universe/threshold`）はリンクと再適用で引き継ぐ。これは参照した母集団を開き直すための条件で、S03の類似局面を横断銘柄から選ぶ指定ではない。母集団の裾を数える閾値は指標の単位で表し、将来損失の `lossThreshold` は単純リターン比率で表す。取得し直すと同じ設定でも入力履歴・構成が変わり得る。下側閾値が未指定のS03/S04では計算だけに−5%を仮定し、リンクや履歴復元には未指定を引き継ぐ。値を表示したフォームを利用者が適用したときだけ指定値にする。S05は利用者の元条件と計算時の仮定・出典を区別して凍結する。

| 分析 | 保存に使う量と識別 | 欠損・比較条件 |
|---|---|---|
| 現在位置（dp-v1.1） | 設定ID、対象指標・単位・裾の閾値、cohortのID/定義、基準日、採用・除外件数と取得状態、実際に観測した現在値・順位・裾割合 | 同銘柄の過去は現在行を除外し、横断は自己銘柄を除外。横断の現行リストは過去の構成を保証しない。現在位置を将来事象の確率にしない |
| 終値経路（paths-v1.1） | 設定ID、群ID、無条件と選択群それぞれの採用・完了・打切り、step別標本数と経験分位、完了終端のq10/q50/q90・下側事象の割合 | 判断終値から残りR有効観測後の終値まで。先着は日中高安を用いない。最大逆行・初回復・初下落からの待機は異なる量 |
| 資金比較（policies-v1） | 設定ID、populationId、inputId、選択群、初期資本・通貨・判断終値・合成株数、費用、売買・再参入・終端規則、全代案の共通実行件数・除外・未執行と集計 | 全案で同じ完了経路と実行可能部分集合。終端は同じR日の有効引けに清算し、現金化も最初の有効寄りまでの窓を負う |

dp-v1.1、paths-v1.1では、同じ符号の非ゼロ比較で小数演算の差が `min(1e-10ポイント, |境界|×1e-12)` 以下なら等号に含める。S02の順位と裾、S03の終値先着・終端損失・区間内の事象判定、S04の売買信号と損失判定がこの規則を共有する。0%の平坦な観測は微小な正負の閾値に達しない。S04は資産計算の精度より小さい損失閾値について割合をnullとし、理由を保持する。

### S05の凍結とS06の採点

保存時には設定識別子だけでなく、判断内容と実際に提示・選択した数値を不変の記録へコピーする。銘柄、市場、asOf、実際の最終有効日と判断終値、仮説起点、H/k/R、使用した履歴範囲・修復版と品質上の制約も残す。取得に失敗した参照や利用していない母集団は理由付きで未確認とする。後から取り直した結果を当初表示していた値として埋めない。内容IDは設定・入力変更の検知に使うラベルであり、元データの署名ではない。

事象を予測として採点する場合は、保存時に対象（例「判断終値からR有効観測後の終値リターンがa%以下」）、比較方向・等号規則、下側閾値a、残りR、条件付き/無条件の予測値・出典とモデル版を固定する。確率は[0,1]、リターンや幅は%とする。対応する値がなければ採点項目を欠損のまま保つ。個々の将来リターンに対して被覆を測れるのは事前に指定した終端の経験分位帯である。平均・損失割合の推定誤差を表すブロック区間は別の対象である。標本が異なるS03終値リターンと、S04費用控除後の方針損益の事象も区別する。

判断の本文、見送りと比較案、棄却条件、凍結値、出自は改訂で上書きせず、後の再評価を追記する。匿名所有者を確認してサーバーが付ける受付時刻と、入力の最終観測・最初の評価対象日を別々に保持する。遡及入力・端末退避・移行の出自は同期後も維持する。同日の日足だけで凍結前に当日の寄りが既知だった可能性を排除できない場合や、欠測で順序を立証できない場合は前向きの実績から外し、件数と理由を示す。未来の観測が足りなければ評価を待機・部分観測とする。
