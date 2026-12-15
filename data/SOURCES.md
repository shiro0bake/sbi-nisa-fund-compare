# マスターデータの出典と確認日

確認日: 2026-12-15（投信マイレージ付与率は SBI証券公表の 2026/12/11 時点一覧）

`funds_master.json` の各値は以下の公開情報で確認した。信託報酬・マイレージ付与率は
改定されることがあるため、利用前に必ず最新の目論見書・SBI証券ページで再確認すること。

## 投信マイレージ付与率（全14本）

- SBI証券「投信マイレージサービスポイント付与率一覧（2026/12/11時点）」
  https://search.sbisec.co.jp/v2/popwin/info/home/pop6040_fundmileage.html
  - 月間平均保有金額1,000万円未満の場合の付与率を採用。
  - 例: eMAXIS Slim 全世界株式（オール・カントリー）0.0175%、SBI・V・S&P500 0.022%、
    たわらノーロード 全世界株式 0.05%、eMAXIS Slim 米国株式（S&P500）0.028%、
    eMAXIS Slim 先進国株式インデックス（除く日本）0.0349%、
    ニッセイ外国株式インデックスファンド 0.0351%、
    ステート・ストリートS&P500インデックス・オープン 0.025% など。

## 協会コード・設定日・信託報酬

主な確認先（運用会社・販売会社の公開ページ、月次レポート、目論見書）:

| ファンド | コード | 設定日 | 信託報酬（税込） | 主な出典 |
|---|---|---|---|---|
| eMAXIS Slim 全世界株式（オール・カントリー） | 0331418A | 2018-10-31 | 0.05775%以内 | https://fund.monex.co.jp/detail/0331418A |
| SBI・全世界株式インデックス・ファンド | 8931217C | 2017-12-06 | 0.1022%程度（実質負担） | https://www.sbiam.co.jp/fund/pdf/8931217C_zensekaikabu_mr_2607.pdf |
| たわらノーロード 全世界株式 | 47312197 | 2019-07-22 | 0.10989%以内 | https://fs.bk.mufg.jp/webasp/pdf/monthly/2019072201_M_202610.pdf |
| eMAXIS Slim 米国株式（S&P500） | 03311187 | 2018-07-03 | 0.0814%以内 | https://www.nikkei.com/nkd/fund/chart/?fcode=03311187 |
| SBI・V・S&P500インデックス・ファンド | 89311199 | 2019-09-26 | 0.0938%程度（実質負担） | https://www.smbcnikko.co.jp/doc-pdf/8942_001.pdf |
| SBI・V・全米株式インデックス・ファンド | 89311216 | 2021-06-29 | 0.0938%程度（実質負担） | https://www.sbiam.co.jp/fund/pdf/89311216_us%20all_mr_2605.pdf |
| ステート・ストリートS&P500インデックス・オープン | 55314241 | 2024-01-11 | 0.0748% | https://fund.monex.co.jp/detail/55314241?type=list |
| eMAXIS Slim 先進国株式インデックス（除く日本） | 03319172 | 2017-02-27 | 0.0899%以内 | https://www.smbcnikko.co.jp/eztrade/pdf/t-nisa-fund_hp.pdf |
| ニッセイ外国株式インデックスファンド | 2931113C | 2013-12-10 | 0.0899%以内 | https://game-of-the-weak.com/asset-industry/fund-comparison/8630/ |
| eMAXIS Slim 国内株式（TOPIX） | 03317172 | 2017-02-27 | 0.143%以内 | https://www.nikkei.com/nkd/fund/chart/?fcode=03317172&type=3year |
| SBI・iシェアーズ・日経225インデックス・ファンド | 89311237 | 2023-07-12 | 0.1133%程度（実質負担） | https://www.sbigroup.co.jp/news/pdf/group/2025/0514_a.pdf |
| eMAXIS Slim 新興国株式インデックス | 0331C177 | 2017-07-31 | 0.1518%以内 | https://www.nikkei.com/nkd/fund/?fcode=0331C177 |
| eMAXIS Slim バランス（8資産均等型） | 03312175 | 2017-05-09 | 0.143%以内 | https://www.sbineotrade.jp/fund/mufjam/emaxis-slim/balance.html |
| ニッセイ・インデックスバランスファンド（4資産均等型） | 29313158 | 2015-08-27 | 0.154%以内 | https://www.nikkei.com/nkd/fund/?fcode=29313158 |

補足:
- 受益者還元型（eMAXIS Slim各ファンド）は純資産規模で料率が下がる段階料率のため、
  マスターには上限料率を入れ、`fee_note` に明記した。
- ファンド・オブ・ファンズ型（SBI・全世界株式、SBI・V各ファンド、
  SBI・iシェアーズ・日経225）は、投資対象ファンド費用を含む「実質的な負担」を
  `trust_fee_pct` に入れ、本体料率を `fee_note` に記した。比較の公平性のため。
- 未確認項目: なし（14本すべてのコード・設定日・信託報酬・マイレージ率を確認済み）。
  ただし料率は今後改定されうる。

## 履歴データについて

- 同梱の `data/history_sample.json` は **サンプルデータ**（固定シードの乱数生成）であり、
  実在ファンドの実績ではない。画面上部にも明記している。
- 実データを使う場合は、投資信託協会・運用会社の公式公開CSVなど、利用規約上
  問題のない公開ソースを `funds_master.json` の `data_source.url` に設定するか、
  CSVインポート／`scripts/update_data.py --input-csv` で取り込む。
  証券会社ページのスクレイピングは行わない設計。
