# S08 逆算バリュエーション専用契約 v1

S01共通型は変更しない。実装は `app/lib/reverse-valuation.ts` と `app/lib/valuation-provenance.ts`。手入力画面は `/valuation`。S09の自動取得、同業種や過去の実績分布は含まない。価格APIも呼ばない。

## 数値・単位・時間

正利益の一般事業会社のみ。銀行・その他の業態、利益0・赤字は適用不可。

- 価格P₀とEPSは同じ通貨/株。純利益N₀は百万通貨、希薄化後加重平均株式数S₀は百万株。N₀/S₀が通貨/株になる。期末発行済株式数との無条件な混用は不可。
- EPS route: `E_t=E0*(1+growth)^t`。保存上のdilutionは**適用しない**。NI route: `N_t=N0*(1+growth)^t`、`S_t=S0*(1+dilution)^t`、`E_t=N_t/S_t`。d<0は買戻し。g,d>-1。
- Hは起点からの整数1〜30年。S01の営業日horizonとは別。基準会計期末と予測起点、H年後は別で画面に並べる。基準年次EPSを起点の利益水準に置き、起点の1年後から年末配当を仮定。実際の決算日や支払日の再現ではない。
- payoutは[0,1]。`D_t=payout*E_t`を各年末に受取る。現金保持、利息0、再投資なし、税/費用0。配当は将来の**計算値**で、過去の観測配当ではない。
- `sale=E_H*terminalPER`、`dividends=sum(D_t,t=1..H)`、`wealth=sale+dividends`、`totalReturn=wealth/P0-1`、`annualReturn=(wealth/P0)^(1/H)-1`。年率は終端総資産CAGRでIRRではない。W=0なら年率-100%。targetAnnualReturnは-1以上で、成長率の>-1とは別。
- 成長率は[-0.9,1]の100回二分法、必要PERは`(P0*(1+target)^H-dividends)/E_H`の解析解を[0,100]だけ採用。範囲外は「探索範囲内の解なし」で全域の解なしを断定しない。PER=0/payout=0/target=-1は全成長率が複数解。どの逆算も順計算し年率差1e-8以内を検算。境界の浮動小数丸めだけPER1e-10倍、成長端点資産の相対1e-12を許容し、範囲へ丸めても同じ検算を要求する。
- 必要PERでは端点資産W0=B、W100=B+100E_Hを先に評価。丸め誤差の一次的な目安を `δW=8ε(H+1)W100 + 8εH(1+c)W*`（ε=Number.EPSILON、c=max(1,|r|)/(1+r)）とする。係数8は各年の演算とpowの丸めへの保守的な余裕で、厳密な数学的誤差保証ではない。r=-1はW*=0が厳密で、保持した配当Bが正ならPER≥0の全域でno-solutionとする。誤差尺度の第2項を0にし、極小の1+rの条件数は目標資産項だけに適用する。非有限のδWはinvalid。目標が端点区間からδWより確実に外ならno-solution、近傍で100E_H<=δWなら倍率全域を数値的に識別できずinvalid。幅が識別可能でも解析値が既存の境界丸め許容を越え、目標が端点の誤差近傍にある場合はinvalid。δWで探索範囲を広げたり、任意の倍率を解として選ばない。
- 全入力・途中のNI/株数/EPS/配当・出力・探索端点の有限性を確認。EPSやNI/株数のunderflow、overflowを数値エラーにする。入力不正/適用不可/数値評価不能を正常値で置き換えない。

## フィールド単位の由来

数値は`ValuationField={value,provenance,overriddenObservation?}`。provenanceは次を保持する。

| 属性 | 規則 |
|---|---|
| origin | manual / observed / derived。S08初期入力はmanual。手入力の基準日は観測証明にならない |
| unit | currency/share、million-currency、million-shares、ratio、years、multiple |
| referenceDate | YYYY-MM-DDの実在日。価格はprojectionStartと一致、財務は起点以前 |
| currency | 3文字通貨またはnull。価格・利益・株数の対象通貨メタデータを合わせる。自動FX換算なし。率/年/倍率は対象外null可 |
| reportingScope | consolidated / standalone / null。財務・株数には既知値が必要 |
| accountingPeriod | `{kind:"annual",start,end}`またはnull。年次350〜371日（52/53週含む）。財務・株数では既知かつ一致。四半期を年次としない |
| accountingStandard | 財務会計基準またはnull。NIと株数で一致 |
| splitBasis / shareClass | 同じ株式分割基準IDと株式種類。価格・利益・株数で既知かつ一致必須。文字列一致は利用者の宣言で、基準の監査ではない |
| priceBasis | unadjusted / split-adjusted / total-return-adjusted / unknown / null。価格は前2つのみ。配当調整後や不明の価格をEPSで割らない |
| observation | 観測元provider、sourceUrl、公開日時publishedAt、取得日時retrievedAt、revisionId。origin=observedでは必須。**publishedAtはstringまたはnull**。nullを0時や取得時刻にしない |
| derivation | origin=derivedでformulaとinputFields必須。由来を入力参照で示す。S09側が複数出典を使う場合は別の取得記録で入力グラフを保持する。単一provider属性を複数出典の代表として偽装しない |

金額・株数の基準が不明でもJSONにはnullのまま保存・読込できる。その設定は適用不可となる。未知をmanualへ偽装しない。EPSをNIと株数から作るS09接続は、まずNI routeを使えば両方の由来を設定内に保持できる。

`overrideValuationField(field,value,changedAt,reason)`はmanualへ変え、元の観測/計算値・元provenance（公開時刻、訂正、計算式を含む）をoverriddenObservationへ保持する。以後の編集でも元の値は変えず、上書き日時/理由を更新する。画面の数値または基準情報を編集した場合もこの経路を通す。上書き後は未監査の利用者仮定であり、元の観測の公開時刻チェックに通ったという意味ではない。取得元の秘密キー等はこの公開メタデータへ含めない。

## 開示時点と日付ラベル

`projectionStart`はモデルの暦日起点。自動で取引所やタイムゾーンを推定しない。手入力は自己申告の仮定であってpoint-in-time保証ではない。

観測または計算由来の入力には、`knowledgeCutoff:string|null`へ明示的な**ISO instant**を指定する。形式は`YYYY-MM-DDTHH:mm:ss[.sss]Z`または同じ形式の`+09:00`等のoffset付き。offsetのないローカル日時は拒否する。文字列の先頭日付はprojectionStartと揃える（指定offsetでのモデル起点日ラベル）。公開時刻とcutoffは`Date.parse`の瞬間へ換算して比較し、raw日付文字列で判定しない。

- publishedAt不明、knowledgeCutoff不明、または公開がcutoffより後なら計算を止める。公開日だけ分かる資料を推定午前0時にしない。
- derived入力は入力グラフの知識時点をS09で検証し、この契約へ渡す公開可能時刻を保持する。S08の単一フィールド検査だけでグラフ全体や過去の訂正前スナップショットの保証は得られない。
- 例: 起点日10/30・cutoff `2026-10-30T01:00:00+09:00`に、公開`2026-10-29T17:00:00Z`は未来（日本時間10/30 02:00）。日付文字列が前日でも拒否する。
- 現在の取得データを過去の評価へ自動流用しない。S09は情報がなかった状態、訂正、上書き、取得日時を失わず保存する。

## API・JSON・保存

- `demoValuationSettings()`：架空の仮定。実企業の値を生成しない。
- `projectValuation(settings,key="base")`：okならEPS/倍率/配当/売却/資産/総収益/年率/年別値。失敗はissuesのinvalidまたはinapplicable。
- `solveRequiredGrowth` / `solveRequiredPER`：solved（値・検算値・残差）、no-solution（探索範囲）、multiple（範囲）、invalid（理由）。後3者に偽の数値を付けない。
- `valuationSensitivity`：基本シナリオの他条件を固定した成長×倍率の決定論的な感度表。実績分布や確率ではない。
- `valuationFields`、`validateValuation`：入力一覧と意味・適用条件の確認。
- `parseValuationSettings(json)`：20万文字以下（ファイル読込は200KB以下）、version=1、modelVersion=`eps-cash-per-v1`と全フィールドの有限数/構造/メタデータを検証。origin/unit/companyType/route等のenumは文字列型と値を厳密に検証し、配列・オブジェクト・数値から変換しない。構造が有効で数値の意味や基準が不適合の場合は読込可能だが計算不可。会計期間の一致はkind/start/endの意味で判定し、JSONキー順に依存しない。
- `serializeValuationSettings(settings)`：同じスキーマを検証してJSON化。結果は保存せず再計算。各scenarioのgrowth/dilution/terminalPERにも独立provenanceを保持。
- v1の正式スキーマでは**knowledgeCutoffキーが必須**（manualのみならnull）。作業途中の非公開JSONに互換保証はない。未知版やキー欠落を勝手に現行として補完しない。変更が必要なら新versionまたは明示的移行を追加する。
- 画面は明示操作でlocalStorageキー`sa:valuation:v1`へ保存/読込、JSON貼付/ファイル読込/ダウンロードを提供。自動保存・同期・台帳接続なし。

## S09・R02への引継ぎ

S09はこの契約に適合する財務値を取得後に接続する。権利/アクセス可能性と時点・単位・連結範囲・会計期間・株数基準を確認し、取得できない基準を推定して埋めない。SEC等の開示に接続できても、分割/EPS/価格の基準や公開時刻が不足すれば適用不可を維持する。基準の分からないstock API価格の自動利用は不可。S08は市場/銘柄に応じたlive adapterを実装していない。利用できるデータ源については監督の`docs/decision-value-sessions/results/data-preflight.md`をS09が参照する。

R02は`/valuation`への共通入口を配線する。現画面からはS01の`decisionHref`を使って判断の入口へ戻れる。URL共通条件は戻りリンクに保持するだけで、tickerを表示してもデモ財務をその銘柄に結び付けず、S01のhorizonを年へ変換しない。S02/S07/ledger/共通入口/共有型は変更しない。

## S09で加えた後方互換拡張

`observation.financialEvidence` はoptionalで、米国年次財務のissuer/CIK/ticker、原数値/単位とmillion変換、会計期間、提出/再掲/訂正、受付/取得時点、利用権限を厳密検証して保持する。S08の既存generic入力・schema 1・端末保存キーは維持。新規取得と取込の契約は [財務データ契約](fundamental-data-contract.md) を参照。

financialEvidenceを持つ自己仮定は元財務の時点保護を再検査する。提出/期末/既知公開が未来の値、または公開不明で取得前の知識時点へ戻した値は、予測起点の編集や設定復元後も計算不可。独立した本人の手入力は過去の観測証拠ではない。S08設定は従来の20万UTF16文字を維持し、UTF8ファイル上限600,000bytesを使って貼付/書出し/再取込を揃える。

## S09独立点検後の由来検査

同一法定提出の財務付き自己仮定は現用と元観測を独立した深いコピーで保持し、原数値/指標/単位・期間・提出・各時点を構造比較する。片側欠落・原資料の入れ替え・同一提出のform/filed/既知時刻の矛盾は設定復元でも直接計算でも拒否する。モデル値と、理由を保持したscope/share/splitの自己仮定は変更可。既存のfinancialEvidenceなしの手入力はこの追加の同一資料検査の対象外で、元の時点ゲートは維持する。
