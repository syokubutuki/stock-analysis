# S08 独立レビュー

- レビュー担当: /root/s08_review、gpt-6-astra / xhigh、実装者と別コンテキスト。
- 対象コミット: 416ae2032edb48c15edc5a90a1f4ff241e66e490。
- 専用作業場所: C:/Users/hikar/.codex/worktrees/dv-review-s08/stock-analysis、detached HEAD一致・ソースclean確認済み。
- 判定: 受入れ保留。以下3件のP2を修正して再レビューする。ブラウザ・サーバーは未起動。

## P2: JSONの非文字列enumで公開時点の検査を回避

valuation-provenance.ts:32–33 のString変換がorigin:["observed"]を受理し、公開日時2027年、knowledgeCutoff:nullでもparse/projectが成功する。origin:["derived"]もderivationなしで通る。origin/unit/companyType/routeを厳密な文字列enumとして検証し、配列・オブジェクト・数値等を拒否する回帰を追加する。

## P2: 会計期間のキー順で同一期間を不一致にする

reverse-valuation.ts:77–78 のJSON.stringify比較により、純利益側{kind,start,end}と株数側{end,start,kind}の同一値が適用不可になる。期間属性を個別に比較し、順序非依存と真の期間不一致の対照を検証する。

## P2: 必要PER逆算の桁落ちを解なしと誤分類

reverse-valuation.ts:165–168。価格1500、EPS100、30年、成長−90%、配当性向20%、PER15の順計算年率−0.1951964669677997を目標にすると、PER0/100も同じ年率なのに、差引き誤差約8.88e-16を終端EPS約1e-28で割って必要PER約8.88e12と算出しno-solutionになる。数値的に識別できない場合はinvalidとして説明し、真の探索範囲外と区別する。通常の解、真の範囲外、端点と低感度の境界を確認する。

## 独立確認の証跡

独立逐年順計算540条件は全一致、成長逆算540件成功。PER逆算は30年/−90%/配当ありの12ケースで上記誤分類。配当現金保持、instant等時/1ms未来、null保持、override反復、未知版/欠落/型、基準不明・不一致、複数解/真の範囲外/overflowの追加7群を確認した。

専用作業場所のtmp-review/にindependent-report.json、contract-edge-report.json、origin-array-*.json、same-period-reordered.json、per-cancellation.mts等を保存。修正後に反例の追試とdesktop/narrowで独立した実動確認が必要。

## 修正候補の追試（2026-11-01）

f76eace3bcf7e555c18aff7385752740205b859dで初回のP2 3件の修正を独立確認。540条件の順計算・成長逆算を照合し、PER逆算は解527件、数値識別不能13件、範囲内由来の目標を範囲外とした誤判定0件だった。

追加P3として、目標年率−100%、価格1500、EPS100、H1、成長0、配当性向1e-14を再現した。確定配当1e-12が正なので非負の期末PERで終端資産0には届かないが、端点丸めでPER0を解として表示した。監督がこの厳密な0の境界を修正し、回帰テストを追加。新候補の独立追試とdesktop/narrow実動の判定待ち。

## 最終受け入れ（2026-11-01）

独立Astra担当は7af6ed1c98fa12d3369983b2bfb3f65c20dc3871を受け入れ可と判定し、監督は証跡とコミットを照合した。最初のP2 3件と追加P3を解消。540条件の逐年順計算と成長率逆算が全件一致。PER逆算は解527件、低感度で識別不能13件、既知解の範囲外誤分類0件。

独立Edgeの1440/390pxで入力拒否後の状態保持、真の期間不一致、低感度/範囲外、目標−100%の配当あり/なし、公開時刻の等値と1ms未来、元観測・訂正情報を残す反復上書きと保存復元、リサイズと再マウントを確認した。pageerror・価格財務API通信・文書横溢れはいずれも0。開発用解析scriptを試験で遮断したconsole4件を区別した。専用port3298とbrowserを終了、clean。独立証跡はdv-review-s08/stock-analysis/tmp-review/recheck-report.json、recheck-boundaries.json、recheck-browser-report.json、final-cleanup.json。

S09へ渡す容量制約がある。日本語の出典を含む131,799文字・235,979 bytesの有効な設定は、貼付復元は可能だが、書き出したファイルを200KB上限で再読込できない。S09で貼付・ファイル・書出しが同じ有効な設定を往復できるよう互換性を保って揃える。
