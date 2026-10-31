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
