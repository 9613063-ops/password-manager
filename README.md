# パスワード管理

自分用のパスワード生成・管理アプリ。`docs/` がアプリ本体で、GitHub Pages から配信する。

- データは端末内で暗号化してから保存する（PBKDF2-HMAC-SHA256 60万回、AES-256-GCM）。
- 同期先は自分の非公開リポジトリの `vault.json`。暗号化したデータだけを送る。
- マスターパスワードを忘れると復元できない。
- 過去の暗号化データは同期先のコミット履歴に残る。マスターパスワードを変えても、古い履歴は古いパスワードで開ける。

このリポジトリにパスワードやトークンを入れないこと。

## テスト

`docs/` を localhost で配信し、`node test/basic.js http://localhost:8123/` と `node test/sync.js http://localhost:8123/` を実行する（Playwright が必要）。
