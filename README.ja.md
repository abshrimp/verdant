# VERDANT

[English](README.md) | **日本語**

WebGPUで作成したオープンワールドゲームのデモです。自作エンジンで動いています。

![昼の草原](docs/screenshots/day.jpg)

| 夕方 | 夜 | ボス |
| --- | --- | --- |
| ![夕方](docs/screenshots/sunset.jpg) | ![夜](docs/screenshots/night.jpg) | ![扇形の攻撃範囲を出すドラゴンに斬りかかる](docs/screenshots/dragon.jpg) |

## 主な機能

- **自作のWebGPUレンダラー**：地形、草、木、海はそれぞれGPUで描いています。
  - 地形：CDLOD
  - 草：GPUでカリング
  - 木：GPU駆動でLOD付き
  - 海：FFT
  - ほかに地形の影のベイク、アニメ風景調の色調補正付きHDR出力

## 動作環境

- WebGPUに対応したブラウザ（PC/Androidは最新のChromeかEdge。macOS/iOSはWebGPUに対応したSafari）
- ソースから動かす場合はNode.js 22.12以上（推奨は24）

## 起動方法

```sh
git clone https://github.com/abshrimp/verdant.git
cd verdant
npm ci
npm run dev
```

Viteが表示するURL（通常は `http://localhost:5173`）を開いてください。

```sh
npm run build     # dist/ に本番ビルド（キャッシュ用のService Worker付き）
npm run preview   # ビルドをローカルで確認
npm test          # CPUで動く回帰テスト（GPU不要）
```

コードはPrettierで整形しています（設定は `.prettierrc.json`）。`npx prettier@3 --write .` で整形できます。`tools/` のPythonはBlack（`black tools`）です。

スマホで試すときはHTTPSで配信してください。例えば `cloudflared tunnel --url http://localhost:5173` を使います。Viteの設定で `*.trycloudflare.com` は許可済みです。

## 操作方法

| PC | タッチ |
| --- | --- |
| 画面をクリックしてマウスで視点移動 | ドラッグで視点移動 |
| WASDで移動、Zを押している間はゆっくり歩く | 左のスティック |
| Shiftでダッシュ | ダッシュボタン |
| Spaceでジャンプ | ジャンプボタン |
| Xまたは短いクリックで攻撃 | 攻撃ボタン |
| ホイールでズーム、Escでマウスを解放 | ピンチでズーム |

右上の設定メニューでは、次の項目を変えられます。

- 解像度、フレームレート上限（60・30・無制限。30にすると発熱を抑えられます。メニュー中・放置中・重い状態が続いたときは自動で30になります）
- アップスケーリング（FSR 1。高DPIの画面では最初からオン）
- カメラ距離、時刻
- 音量、HUDの大きさ
- フルスクリーン、インストール
- 進行状況のリセット（ATK・最大HP・撃破数を初期値に戻し、スタート地点へ。確認あり）

## URLパラメータ

| パラメータ | 効果 |
| --- | --- |
| `?quality=low` / `?quality=high` | 地形と植生の初期負荷。タッチ端末の既定は `low` |
| `?water=lite` | FFTの海の代わりに軽量な水で開始 |
| `?enemy=1`・`2`・`3` | スタート地点の近くにオーク・イエティ・ドラゴンを1体出す（お試し用） |
| `?gpuTime` | FPS表示の横にGPU時間を表示（timestamp queryが必要） |
| `?hdr=16` | HDRの描画先を軽い `rg11b10ufloat` ではなく従来の `rgba16float` にする（比較用） |
| `?prepass=0` | 木の葉の深度プリパスをオフにする（比較用） |
| `?gen=cpu` | 島の地形をGPUではなくCPU（Web Worker）で生成する（比較用） |

## フォルダ構成

```
src/
  main.js            起動、HUD、設定、メインループ
  engine/            レンダラー、環境とポストプロセスのシェーダー、昼夜、
                     アバター、剣の戦闘、敵、攻撃範囲の表示、モンスターのスキニング
  native/            WebGPUヘルパー、草、木（Nanite方式のDAGカット）、ワールドのシェーダー
  world/             島の生成（Web Worker）、ランドマーク、道
  controls/          キーボード・マウス・タッチ入力とカメラ
  ui/                オーディオミキサー、ミニマップ、表示領域とPWA、位置の保存
public/              モデル、アニメーション、テクスチャ、音声、PWAのマニフェストとService Worker
tools/               PWAビルドプラグインと、一部の素材を作ったオフラインスクリプト
tests/               Nodeの回帰テスト（npm test）
credits/             外部のコードと素材の出典・ライセンス
```

開発メモ：木のジオメトリは通常、起動時にez-treeで生成します。生成処理を含まないビルドを作る手順は次のとおりです。

1. `?bakeTrees=1&quality=low` を付けて開く
2. 設定の **Export tree assets** で書き出す
3. `trees.vtr` を `public/tree-assets/` に置く
4. `npm run build:native` を実行する

## ライセンス

このプロジェクトのコードは [MIT License](LICENSE) で公開しています。他者のコードや素材はそれぞれのライセンスに従います（下記と [`credits/`](credits/) を参照）。

## クレジット

オープンソースのコードと、自由に使えるライセンスの素材を使っています。出典とライセンス本文はすべて [`credits/`](credits/) にあります。

- コード（MIT）：[AMD FidelityFX Super Resolution 1](https://github.com/GPUOpen-Effects/FidelityFX-FSR)、[web-ocean](https://github.com/Noniv/web-ocean)、Inkwell WebGPU Grass、[threejs-nanites / Nanite Forest](https://github.com/VictorZakharov/threejs-nanites)、Spark Engine、False Earth、[ez-tree](https://github.com/dgreenheck/ez-tree)
- キャラクター：VRoidプロジェクトのサンプルアバター（再配布可、クレジット不要）
- アニメーション：Kevin Iglesias『Human Basic Motions FREE』（[www.keviniglesias.com](https://www.keviniglesias.com)）、ACCADのモーションキャプチャ、Quaternius『Universal Animation Library』1・2（CC0）
- モンスターと剣：Quaternius（CC0）。スライム：PINKCANNON（CC0）
- フィールド曲・環境音・その他の効果音：Pixel-boy / Sparklin Labsの「Superpowers」素材パック（CC0）
- 足音・敵に気づかれたときの音：[効果音ラボ](https://soundeffect-lab.info/)
- 戦闘曲・ボス曲：[ユーフルカ](https://youfulca.com/)『Grim Determination』『Furious Battle』
- ゲームオーバー：[Howling-Indicator](https://howlingindicator.net/)『ゲームオーバー8bit』
- UIフォント：Cinzel、Alegreya Sans（SIL OFL 1.1、Google Fontsから読み込み）
