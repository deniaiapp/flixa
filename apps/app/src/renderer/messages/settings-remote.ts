import { defineMessages } from "../../shared/i18n";

/** Settings → Remote access (`components/RemoteAccessPanel.tsx`). */
export const settingsRemoteMessages = defineMessages({
  en: {
    title: "Remote access",
    description:
      "Follow and reply to your threads from another device's browser, such as your phone. Devices connect straight to this computer while Flixa App is running.",
    allowDevices: "Allow paired devices to connect",
    allowDevicesHint: "Only devices you paired with the link below can use it.",
    notListening: "Not listening: {error}",
    errorPortInUse: "Port {port} is in use by another program. Pick another port.",
    errorPortDenied: "The system does not let the app listen on port {port}.",
    errorAddressGone: "This computer does not have the address {address} right now.",
    errorNeedsCertificate:
      "This address needs a certificate, because its network does not encrypt. Set one below, or pick the Tailscale address or “this computer only”.",
    errorNotBuilt:
      "The page for remote devices is not built. Run the app's build once (pnpm build).",
    warning:
      "{lead}. Pair only your own devices. Without a certificate the connection is not encrypted, so a Wi-Fi or wired address needs one (below).",
    warningLead: "A paired device can make agents run commands on this computer",
    whereItListens: "Where it listens",
    addressNeedsCertificate: "{address} · {name} · needs a certificate",
    https: "HTTPS",
    httpsDescription:
      "Devices connect over HTTPS and can show notifications. Pick one way to get a certificate.",
    httpsOn: "HTTPS is on for {names}. The certificate expires on {date}.",
    httpsExpiresSoon:
      "HTTPS is on for {names}. The certificate expires on {date}: get a new one before then.",
    httpsOff: "No certificate: plain HTTP.",
    certFile: "Certificate file",
    certFileHint: "PEM, with its chain.",
    keyFile: "Private key file",
    keyFileHint: "PEM, without a password. It stays on this computer.",
    removeCertificate: "Stop using the certificate",
    tailscaleCertificate: "Get a Tailscale certificate",
    renewCertificate: "Renew",
    recommended: "Recommended",
    inUse: "In use",
    methodTailscale: "Tailscale",
    methodTailscaleText:
      "A certificate every browser trusts, for this computer's Tailscale name. Works away from home too. Needs Tailscale on this computer and on the device.",
    methodAuthority: "This app's own authority",
    methodAuthorityText:
      "For the Wi-Fi or wired address. Install the authority on each device once. It can vouch for this kind of private address only, never for a website.",
    methodSelfSigned: "Self-signed",
    methodSelfSignedText:
      "For the Wi-Fi or wired address, with nothing to install. Still encrypted, but the browser warns on every visit and notifications do not work.",
    makeCertificate: "Create and use",
    makeCertificateAgain: "Create again",
    noPrivateAddress:
      "This computer has no Wi-Fi or wired address on a private network to create one for.",
    authorityTitle: "This app's authority",
    authorityText:
      "Devices install it under Pair a device, once each. Remove it from them when you delete it here.",
    setupStep: "1. First time on a device: install the authority",
    setupStepText:
      "Open this on the device. It is a plain HTTP page only for installing the authority, with the steps for iPhone and Android; nothing private goes over it.",
    setupQr: "QR code of the setup page",
    pairStep: "2. Pair",
    pairStepText: "Once the authority is installed and trusted, open this link on the device.",
    fingerprint: "SHA-256 fingerprint. Check that the device shows the same before you trust it.",
    deleteAuthority: "Delete the authority",
    deleteAuthorityTitle: "Delete this app's authority?",
    deleteAuthorityText:
      "Its key and the certificate it signed are deleted, and HTTPS stops if it used them. Remove the authority from the devices that installed it too.",
    ownFiles: "Use certificate files of your own",
    ownFilesText:
      "A certificate the device's browser accepts for the name it is for, such as one from mkcert with its authority installed on the device.",
    tailscaleCertificateHint:
      "Runs {command}. The ts.net name appears in public certificate logs. Valid for 90 days: click again to renew.",
    working: "Working…",
    address: "Address",
    addressHint: "An address of this computer that your devices can reach.",
    addressLoopback: "{address} · this computer only",
    notAvailableNow: "not available now",
    port: "Port",
    portHint: "1024 to 65535.",
    save: "Save",
    otherNames: "Other names of this computer",
    otherNamesHint:
      "Names devices use instead of the address, such as {example}. Other names are refused.",
    allowApprovalChanges: "Remote devices may change approval modes",
    allowApprovalChangesHint:
      "Off, a device can answer approvals but cannot make threads ask less often than your default mode.",
    pairDevice: "Pair a device",
    pairDescription:
      "Open this link on the device or scan the code. Each link pairs one device; do not share it.",
    pairDescriptionNames: "{description} It uses the first name above.",
    pairDescriptionLoopback:
      "{description} With “this computer only” it opens on this computer alone: pick another address above.",
    pairingLocked:
      "Pairing is locked after several wrong attempts. Make a new link to pair a device.",
    qrCode: "QR code of the pairing link",
    copyLink: "Copy the link",
    newPairingLink: "New pairing link",
    pairedDevices: "Paired devices",
    pairedDescription: "Devices unused for 30 days are removed.",
    noDevices: "No device is paired.",
    connected: "Connected",
    lastSeen: "Last seen {time}",
    removeDevice: "Remove {device}",
    remove: "Remove",
    removeAll: "Remove all devices",
  },
  ja: {
    title: "リモートアクセス",
    description:
      "スマートフォンなど別のデバイスのブラウザーから、スレッドを確認・返信できます。Flixa App の起動中、デバイスはこのコンピューターに直接接続します。",
    allowDevices: "ペアリングしたデバイスの接続を許可",
    allowDevicesHint: "下のリンクでペアリングしたデバイスだけが利用できます。",
    notListening: "待ち受けていません: {error}",
    errorPortInUse: "ポート {port} はほかのプログラムが使っています。別のポートを選んでください。",
    errorPortDenied: "システムがポート {port} での待ち受けを許可していません。",
    errorAddressGone: "このコンピューターには現在、アドレス {address} がありません。",
    errorNeedsCertificate:
      "このアドレスのネットワークは暗号化されないため、証明書が必要です。下で証明書を設定するか、Tailscale のアドレスか「このコンピューターのみ」を選んでください。",
    errorNotBuilt:
      "リモートデバイス用のページがビルドされていません。アプリのビルドを一度実行してください (pnpm build)。",
    warning:
      "{lead}。ペアリングするのは自分のデバイスだけにしてください。証明書がないと通信は暗号化されないため、Wi-Fi や有線のアドレスでは下で証明書を設定してください。",
    warningLead:
      "ペアリングしたデバイスは、このコンピューター上でエージェントにコマンドを実行させることができます",
    whereItListens: "接続の待ち受け",
    addressNeedsCertificate: "{address} · {name} · 証明書が必要",
    https: "HTTPS",
    httpsDescription:
      "デバイスが HTTPS で接続し、通知も使えるようになります。証明書の取得方法を 1 つ選んでください。",
    httpsOn: "{names} で HTTPS が有効です。証明書の有効期限は {date} です。",
    httpsExpiresSoon:
      "{names} で HTTPS が有効です。証明書の有効期限は {date} です。それまでに新しい証明書を取得してください。",
    httpsOff: "証明書なし: 暗号化されていない HTTP です。",
    certFile: "証明書ファイル",
    certFileHint: "PEM 形式。チェーンも含めます。",
    keyFile: "秘密鍵ファイル",
    keyFileHint: "PEM 形式、パスワードなし。このコンピューターの外には出ません。",
    removeCertificate: "証明書の使用をやめる",
    tailscaleCertificate: "Tailscale の証明書を取得",
    renewCertificate: "更新",
    recommended: "推奨",
    inUse: "使用中",
    methodTailscale: "Tailscale",
    methodTailscaleText:
      "どのブラウザーも信頼する証明書を、このコンピューターの Tailscale の名前で取得します。外出先からも使えます。このコンピューターとデバイスの両方に Tailscale が必要です。",
    methodAuthority: "このアプリの認証局",
    methodAuthorityText:
      "Wi-Fi や有線のアドレス用です。各デバイスに認証局を一度インストールします。この認証局が保証できるのはプライベートアドレスだけで、Web サイトの証明書は作れません。",
    methodSelfSigned: "自己署名",
    methodSelfSignedText:
      "Wi-Fi や有線のアドレス用で、インストールは不要です。通信は暗号化されますが、ブラウザーが毎回警告を表示し、通知は使えません。",
    makeCertificate: "作成して使う",
    makeCertificateAgain: "作り直す",
    noPrivateAddress:
      "このコンピューターには、証明書を作れるプライベートネットワークの Wi-Fi や有線のアドレスがありません。",
    authorityTitle: "このアプリの認証局",
    authorityText:
      "各デバイスへのインストールは「デバイスをペアリング」から 1 回ずつ行います。ここで削除したら、デバイスからも削除してください。",
    setupStep: "1. 初めてのデバイス: 認証局をインストール",
    setupStepText:
      "デバイスでこれを開いてください。認証局のインストール専用の HTTP ページで、iPhone と Android の手順が表示されます。秘密の情報は送りません。",
    setupQr: "セットアップページの QR コード",
    pairStep: "2. ペアリング",
    pairStepText: "認証局をインストールして信頼したら、デバイスでこのリンクを開いてください。",
    fingerprint:
      "SHA-256 フィンガープリント。信頼する前に、デバイスに同じ値が表示されることを確認してください。",
    deleteAuthority: "認証局を削除",
    deleteAuthorityTitle: "このアプリの認証局を削除しますか?",
    deleteAuthorityText:
      "認証局の鍵と、認証局が署名した証明書を削除します。それを使っていた場合、HTTPS は止まります。インストールしたデバイスからも認証局を削除してください。",
    ownFiles: "自分の証明書ファイルを使う",
    ownFilesText:
      "デバイスのブラウザーが受け入れる証明書を指定します。たとえば、認証局をデバイスにインストールした mkcert の証明書です。",
    tailscaleCertificateHint:
      "{command} を実行します。ts.net 名は公開の証明書ログに記録されます。有効期間は 90 日で、もう一度クリックすると更新します。",
    working: "処理中…",
    address: "アドレス",
    addressHint: "デバイスから到達できる、このコンピューターのアドレスです。",
    addressLoopback: "{address} · このコンピューターのみ",
    notAvailableNow: "現在は利用できません",
    port: "ポート",
    portHint: "1024 から 65535 まで。",
    save: "保存",
    otherNames: "このコンピューターの別名",
    otherNamesHint:
      "デバイスがアドレスの代わりに使う名前です ({example} など)。それ以外の名前は拒否されます。",
    allowApprovalChanges: "リモートデバイスによる承認モードの変更を許可",
    allowApprovalChangesHint:
      "オフの場合、デバイスは承認に応答できますが、デフォルトより確認の少ないモードにはできません。",
    pairDevice: "デバイスをペアリング",
    pairDescription:
      "デバイスでリンクを開くか、コードを読み取ってください。1 つのリンクで 1 台だけペアリングできます。共有しないでください。",
    pairDescriptionNames: "{description}上の最初の名前を使います。",
    pairDescriptionLoopback:
      "{description}「このコンピューターのみ」ではこのコンピューターでしか開けません。上で別のアドレスを選んでください。",
    pairingLocked:
      "何度も失敗したため、ペアリングはロックされています。新しいリンクを作成してください。",
    qrCode: "ペアリングリンクの QR コード",
    copyLink: "リンクをコピー",
    newPairingLink: "新しいペアリングリンク",
    pairedDevices: "ペアリング済みのデバイス",
    pairedDescription: "30 日間使われていないデバイスは削除されます。",
    noDevices: "ペアリング済みのデバイスはありません。",
    connected: "接続中",
    lastSeen: "最終接続: {time}",
    removeDevice: "{device} を削除",
    remove: "削除",
    removeAll: "すべてのデバイスを削除",
  },
});
