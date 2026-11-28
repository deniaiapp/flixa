# Installing Deni AI Flixa App

Flixa App is in beta. Downloads are on the
[releases page](https://github.com/deniaiapp/flixa/releases) under the tags that start with
`app-v`.

The builds are **not signed with a paid developer certificate**, so Windows and macOS ask
before they run the app for the first time. The steps below are the normal way to allow an
app you chose to trust. Each release lists the SHA-256 of every file in `SHA256SUMS.txt`, to
check that a download is the file the release was built with.

| Your computer                | File                                        |
| ---------------------------- | ------------------------------------------- |
| Windows (64-bit)             | `Flixa-App-<version>-win-x64.exe`           |
| Mac with Apple silicon (M1…) | `Flixa-App-<version>-mac-arm64.dmg`         |
| Mac with an Intel processor  | `Flixa-App-<version>-mac-x64.dmg`           |
| Linux (64-bit)               | `Flixa-App-<version>-linux-x86_64.AppImage` |

## Windows

1. Run the `.exe` installer.
2. Windows shows **"Windows protected your PC"**. Click **More info**, then **Run anyway**.
3. Follow the installer.

## macOS

1. Open the `.dmg` and drag **Deni AI Flixa App** into **Applications**.
2. Open the app once. macOS says it **could not verify** the app and does not open it.
3. Open **System Settings → Privacy & Security**, scroll down to **Security**, and click
   **Open Anyway** next to the message about Flixa App. Confirm with your password or Touch ID.
   (On macOS 14 and earlier you can instead right-click the app and choose **Open**.)

From then on the app opens normally. If you prefer the terminal, this does the same:

```sh
xattr -dr com.apple.quarantine "/Applications/Deni AI Flixa App.app"
```

If macOS says the app **"is damaged"**, the download is the one for the other kind of Mac, or
it was changed on the way: download the file for your Mac again and compare its SHA-256.

## Linux

```sh
chmod +x Flixa-App-*-linux-x86_64.AppImage
./Flixa-App-*-linux-x86_64.AppImage
```

AppImages need FUSE 2 (`libfuse2` on Debian and Ubuntu). Without it, run the file with
`--appimage-extract-and-run`.

## Updating

The app does not update itself and never checks for updates by itself. **Settings → About
→ Check for updates** asks GitHub for a newer release when you click it (versions after
0.1.0-beta.2) and links to its page. To update, install a newer release over the one you
have; your threads, projects and settings stay.

## Removing

Uninstall it like any other app. Your data is in the app data folder, which **Settings →
About → Open the data folder** shows; delete that folder to remove threads, settings and saved
API keys as well.

---

# インストール方法（日本語）

Flixa App はベータ版です。ファイルは
[リリースページ](https://github.com/deniaiapp/flixa/releases) の `app-v` で始まるタグにあります。

**有料の開発者証明書で署名していない**ため、Windows と macOS は初回起動時に確認を求めます。
以下は、自分で信頼すると決めたアプリを許可する通常の手順です。各リリースの
`SHA256SUMS.txt` に全ファイルの SHA-256 を載せているので、ダウンロードしたファイルが
リリースのものと同じか確認できます。

## Windows

1. `.exe` のインストーラを実行します。
2. **「Windows によって PC が保護されました」** と表示されたら、**詳細情報** → **実行** を押します。
3. インストーラの案内に従います。

## macOS

Apple シリコン（M1 以降）は `mac-arm64.dmg`、Intel の Mac は `mac-x64.dmg` を使います。

1. `.dmg` を開き、**Deni AI Flixa App** を **アプリケーション** にドラッグします。
2. 一度アプリを開きます。**開発元を検証できない** と表示され、開きません。
3. **システム設定 → プライバシーとセキュリティ** を開き、下の **セキュリティ** にある
   Flixa App の表示の横の **このまま開く** を押します。パスワードか Touch ID で確認します。
   （macOS 14 以前は、アプリを右クリックして **開く** でも同じです。）

ターミナルを使う場合は、次のコマンドでも同じ結果になります。

```sh
xattr -dr com.apple.quarantine "/Applications/Deni AI Flixa App.app"
```

**「壊れている」** と表示される場合は、もう一方の Mac 用のファイルを開いているか、
ファイルが途中で変わっています。自分の Mac 用のファイルを取り直し、SHA-256 を確認してください。

## Linux

```sh
chmod +x Flixa-App-*-linux-x86_64.AppImage
./Flixa-App-*-linux-x86_64.AppImage
```

AppImage には FUSE 2（Debian / Ubuntu では `libfuse2`）が必要です。無い場合は
`--appimage-extract-and-run` を付けて実行します。

## アップデートと削除

アプリは自動更新せず、自分から更新を確認することもありません。**Settings → About → Check for
updates** を押したときだけ GitHub に新しいリリースを問い合わせ、あればそのページへのリンクを
表示します（0.1.0-beta.2 より後のバージョン）。新しいリリースを上書きインストールすれば、
スレッド・プロジェクト・設定はそのまま残ります。削除は通常のアプリと同じです。データは
**Settings → About → Open the data folder** で開くフォルダにあり、消すとスレッド・設定・保存した
API キーも消えます。
