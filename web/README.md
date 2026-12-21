# osu!wave Custom Web Edition（iPhone Safari 版・非公式）

IPA もサイドロードも使わずに、iPhone の Safari だけで動く osu!wave 風の音楽プレイヤーです。
`.osz` を取り込み、曲を iPhone 本体（IndexedDB）に保存して、オフラインでも再生できます。

公開先（GitHub Pages）: https://liuxishichuan-ctrl.github.io/osu-wave/

> [tohrumeow/osu-wave](https://github.com/tohrumeow/osu-wave)（MIT License）のフォーク内に追加した、独立した Web 版です。
> 既存の Electron 版・iOS 版・Android 版のコードは変更していません。osu! は ppy Pty Ltd の商標です。

## iPhone へのインストール

1. iPhone の **Safari** で上の URL を開く
2. 共有ボタン（□↑）→ **ホーム画面に追加** → 「Web アプリとして開く」がオンになっていることを確認して **追加**
3. ホーム画面の osu!wave アイコンから起動（初回はネット接続が必要。以降はオフラインでも起動できます）
4. 右上の ↓ ボタン →「.osz ファイルを選択」→ **ファイルを選択** → 保存してある `.osz` を選ぶ（複数可）

`.osz` は Safari でダウンロードすると「ファイル」アプリの「ダウンロード」に保存されます。

## 機能

| 区分 | 内容 |
|---|---|
| 再生 | 再生/一時停止、前/次、シークバー、経過/総時間、連続再生、シャッフル、リピート（オフ/全曲/1曲）、ロック画面・コントロールセンターの操作（Media Session）、前回の曲と位置の復元 |
| 速度 | HT 0.75× / DT 1.5×（音程そのまま）/ NC 1.5×（音程も上がる）、0.5〜2.0× の任意速度、「音程を保つ」切替 |
| 音量 | iOS は Web から音量を変えられない仕様のため、通常は本体ボタン。設定でオンにすると Web Audio 経由でアプリ内音量バーが使えます |
| インポート | `.osz` 複数選択、ZIP 展開、曲名/アーティスト（日本語表記優先）/マッパー/BPM（変化範囲）/難易度/BeatmapSet ID の読み取り、背景画像をジャケットとして保存、音声の SHA-256 による重複防止 |
| 安全対策 | ZIP の目次を自前で解析し、エントリごとのサイズ上限・展開量の実測チェック（ZIP 爆弾対策）・CRC 検証・暗号化/未対応形式の拒否。曲名などはすべてテキストとして表示（HTML として解釈しない） |
| 保存 | IndexedDB（曲情報・音声・ジャケット・お気に入り・プレイリスト・履歴・設定）。DB バージョン管理（マイグレーション）、不正レコードの除外、整合性チェックと修復、保存容量の表示、永続化リクエスト |
| バックアップ | 完全バックアップ（音声込み ZIP、サイズ指定で分割）、設定のみバックアップ、復元（分割ファイル一括、既存データとマージ、音声の SHA-256 照合で破損検出）。iPhone では共有シート →「ファイルに保存」で保存 |
| 画面 | ホーム / ライブラリ / 再生画面 / 検索 / お気に入り / プレイリスト / インポート / 設定 / バックアップ・復元 / 再生履歴 |
| ライブラリ | 並び替え（追加日・曲名・アーティスト・BPM・長さ・再生回数・お気に入り優先）、フィルタ（すべて/お気に入り/よく聴く） |
| 検索 | 曲名・アーティスト・マッパー・ソース・タグ・難易度名。ひらがな/カタカナ、全角/半角を区別しません |
| オフライン | Service Worker がアプリ本体（HTML/CSS/JS/フォント/アイコン）をキャッシュ。更新があると「更新」ボタンを表示 |
| プライバシー | 外部サーバーへの通信なし（CSP で制限）。データは端末内のみ |

## 既知の制限（iOS Safari の仕様によるもの）

- **バックグラウンド再生**: 画面ロック中も再生が続くかは iOS のバージョン・状況に依存します。「アプリ内音量」をオンにすると止まりやすくなります。
- **音量**: `audio.volume` は iOS では変更できません（常に最大）。上記の Web Audio 方式で代替しています。
- **ogg 音声**: iOS のバージョンによっては Safari が Ogg Vorbis を再生できません。その曲は「この形式はこの端末で再生できません」と表示されます。
- **ストレージ**: iOS は容量不足時や長期間未使用時に Web アプリのデータを削除することがあります。**定期的にバックアップしてください。**
- **大容量**: `.osz` は1ファイル 600MB まで。バックアップはメモリ上で作るため、曲が多い場合は「1ファイルの最大サイズ」を小さくしてください。
- **ZIP64** 形式の `.osz` には対応していません（通常の `.osz` は対象外）。

## 開発

```bash
cd web
npm ci
npm run dev          # 開発サーバー
npm test             # ユニット + 統合テスト（fake-indexeddb）
npm run build        # dist/ に出力（BASE_PATH 既定 /osu-wave/）
npm run test:build   # ビルド成果物の検証
npx playwright install webkit
npm run test:e2e     # E2E（WebKit・iPhone 15 プロファイル）
```

### GitHub Pages の設定（初回のみ）

リポジトリの **Settings → Pages → Build and deployment → Source** を **GitHub Actions** にします。
以降は `main` の `web/` に変更が入るたびに `.github/workflows/web-pages.yml` がテスト → ビルド → 公開します。

フォーク元の公式サイト用ワークフロー（`site.yml`）は、同じ Pages を上書きしないよう `tohrumeow/osu-wave` でのみ実行するようにしています。

### 構成

```
web/
  index.html              エントリ（CSP・iOS 用 meta）
  vite.config.js          base path、Service Worker 生成
  sw-template.js          Service Worker 本体（ビルド時にキャッシュ一覧を埋め込み）
  public/                 manifest・アイコン・フォント
  src/
    main.js               画面（ルーティング・各ビュー・ミニ/フル再生画面）
    player.js             <audio> 再生、Media Session、速度・音量、状態保存
    lib/zip.js            ZIP 読み書き（CRC・サイズ検証）
    lib/osu.js            .osu パーサー（src/scan.cjs・rates.cjs・iOS 版 Catalog.swift の規則を移植）
    lib/importer.js       .osz 取り込み
    lib/db.js             IndexedDB（マイグレーション・整合性チェック）
    lib/backup.js         バックアップ / 復元
    lib/queue.js          再生キュー・並び替え・検索（DOM 非依存）
    ui/                   DOM ヘルパー・ジャケット
  tests/                  unit / integration / build / e2e
```

既存コードからの再利用: `.osu` の読み取り規則（BPM は最初の赤線、背景は `0,0,"file"` 行、Unicode 表記の優先、エントリサイズ上限、音声 SHA-256 での同一判定）、ロゴ（`src/assets/wave.svg`）、配色、Manrope フォント（SIL OFL 1.1、`public/fonts/manrope-LICENSE.txt`）。
Electron（Node/`fs`/Realm）やネイティブ iOS（Swift/AVFoundation）に依存するコードは持ち込んでいません。

## ライセンス

MIT License — Copyright (c) 2026 tohrumeow（リポジトリ直下の `LICENSE`）。この Web 版の追加部分も同じ MIT License です。
