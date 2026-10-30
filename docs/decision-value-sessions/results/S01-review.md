# S01 独立レビュー記録

2026-10-29。監督が独立担当の結果を保存。

- 実装: gpt-6.1-sol / xhigh、/root/s01。
- 独立レビュー: gpt-6-astra / xhigh、/root/s01_review、会話履歴のforkなし。
- 対象: cb3a903073cdc1a21589c287a4a6aa40173748c0（差分基点55bb6f9）。
- レビューworktree: C:/Users/hikar/.codex/worktrees/dv-review-s01/stock-analysis。
- 結論: 確認範囲で受入れ可能。S02/S07/S08への共通契約引き渡しを妨げるP0〜P2指摘なし。

## 非阻害のP3指摘と修正

NdayMoveChartのEvidenceSummary.comparisonにある「同一分析期間内の全営業日」は、条件計算の準備期間除外を表していなかった。nday-move-paths.tsはscan.firstSignalIndex以降かつs+H<=range.endの起点を使う。独立した80行/lookback30/H5の例で、全完了窓75に対して無条件比較標本45を確認。

推奨文言は「同一分析期間内で条件を計算でき、H日先まで観測できる全起点の無条件分布」。計算変更不要。監督から実装担当へこの文言と結果記録だけを修正し、独立コミットにするよう指示済み。修正hashはorchestration.mdに記録する。

## 独立確認の範囲

- 差分・共通契約・固定テストを精査し、実装担当のfull lint成功（既存268 warnings）、336テスト成功、build成功のログを確認。
- 独立の添字期待値で70ケース成功。履歴21本、表示窓外起点、無効終値、未来行の逆順/値改変、東京/ニューヨークの暦日境界を確認。
- 自分のport3291で実API7203.Tを取得し、H10/k4/残り6、表示履歴短縮、期限超過、起点不明、再読込/戻る、重複URL拒否と復旧、390pxの横溢れなしを確認。
- NdayMoveの条件変更・根拠表示・タブ切替・描画を確認。
- 遅延した旧銘柄応答の遮断と終値のみ投信の約定不可表示を確認。pageerror/console errorなし。
- CrossSectionalEdgeはコード差分と実装担当のdesktop/narrow証跡を点検。独立ブラウザでの再確認はしていない。

証跡: C:/Users/hikar/.codex/worktrees/dv-review-s01/stock-analysis/tmp-review/。
レビュー担当はソースを変更せずGit cleanを確認し、専用サーバー3291/ブラウザを終了して操作権を返却した。

## 保証の限界

市場日付の対応、配信鮮度、修復前を含む当時の情報集合は保証されない。共通契約・画面にこの限定が明示されていることを確認。未来行変更への不変性は修復済み入力を固定した後段に限定する。このレビューは投資効果の実証ではない。
