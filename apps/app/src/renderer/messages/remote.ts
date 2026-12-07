import { defineMessages } from "../../shared/i18n";

/**
 * Remote access as a paired device sees it (`remote.tsx`, `lib/remote-api.ts`,
 * `components/RemoteGate.tsx`, `RemoteDevicePage.tsx`), and its line in the computer's
 * sidebar (`RemoteIndicator.tsx`). The notification texts are those of the main process
 * (`src/main/messages.ts`); change them together.
 */
export const remoteMessages = defineMessages({
  en: {
    thisDevice: "This device",
    notPaired: "This device is not paired",
    howToPair:
      "On the computer, open Flixa App → Settings → Remote access, and open the pairing link shown there on this device (or scan its QR code).",
    howToPairAfter:
      "{reason} On the computer, open Flixa App → Settings → Remote access, and open the pairing link shown there on this device (or scan its QR code).",
    removedOrSignedOut: "It was removed on the computer, or signed out.",
    reconnecting: "Reconnecting… What you see may be out of date.",
    cannotReachTitle: "The computer cannot be reached",
    tryAgain: "Try again",
    connection: "Connection",
    connected:
      "Connected to Flixa App on your computer. Settings, sign-ins, terminals, and deleting or rewinding threads stay on the computer.",
    notConnected:
      "Not connected right now. Flixa App must be running on the computer, and this device must reach it. Settings, sign-ins, terminals, and deleting or rewinding threads stay on the computer.",
    notifications: "Notifications",
    notificationsOn:
      "This browser shows a notification when a run finishes or needs you, while this page is open in the background. A phone that puts the page to sleep shows none until you come back.",
    notificationsOff:
      "Get a notification when a run finishes or needs you, while this page is open in the background. Shown by this browser; nothing is sent to any service.",
    notificationsBlocked:
      "Notifications are blocked for this page. Allow them in the browser's site settings first.",
    notificationsInsecure:
      "Browsers show notifications only for pages loaded over HTTPS. This page came over plain HTTP; put the app behind an HTTPS proxy such as `tailscale serve` to use them.",
    notificationsUnsupported: "This browser shows no notifications for a page.",
    turnNotificationsOff: "Turn notifications off",
    turnNotificationsOn: "Turn notifications on",
    signOut: "Sign out",
    signOutNote: "Unpairs this device. To use it again, open a new pairing link from the computer.",
    signOutDevice: "Sign out this device",
    remoteAccessOn: "Remote access on",
    remoteAccessDevices_one: "Remote access · {count} device",
    remoteAccessDevices_other: "Remote access · {count} devices",
    listeningOn: "Remote access is listening on {address}:{port}.\nSettings → Remote access",
    unreachable: "The computer cannot be reached. Flixa App must be running on it.",
    notRemote: "This is not available from a remote device.",
    answeredWithError: "The computer answered with an error ({status}).",
    didNotCopy: "This browser did not copy.",
    onlyHttps: "Only https links can be opened.",
    notifyApproval: "Needs approval: {note}",
    agentHasQuestion: "The agent has a question",
    notifyFinished: "The run finished.",
    notifyFailed: "The run failed.",
  },
  ja: {
    thisDevice: "このデバイス",
    notPaired: "このデバイスはペアリングされていません",
    howToPair:
      "コンピューターで Flixa App → 設定 → リモートアクセスを開き、そこに表示されるペアリングリンクをこのデバイスで開いてください (QR コードを読み取ることもできます)。",
    howToPairAfter:
      "{reason} コンピューターで Flixa App → 設定 → リモートアクセスを開き、そこに表示されるペアリングリンクをこのデバイスで開いてください (QR コードを読み取ることもできます)。",
    removedOrSignedOut: "このデバイスは、コンピューター側で削除されたか、サインアウトしました。",
    reconnecting: "再接続しています… 表示が最新でない可能性があります。",
    cannotReachTitle: "コンピューターに接続できません",
    tryAgain: "再試行",
    connection: "接続",
    connected:
      "コンピューターの Flixa App に接続しています。設定、サインイン、ターミナル、スレッドの削除と巻き戻しは、コンピューターでのみ行えます。",
    notConnected:
      "現在は接続されていません。コンピューターで Flixa App が起動していて、このデバイスからコンピューターに接続できる必要があります。設定、サインイン、ターミナル、スレッドの削除と巻き戻しは、コンピューターでのみ行えます。",
    notifications: "通知",
    notificationsOn:
      "このページをバックグラウンドで開いている間、実行が完了したときや対応が必要なときに、このブラウザが通知を表示します。ページをスリープさせるスマートフォンでは、ページに戻るまで通知は表示されません。",
    notificationsOff:
      "このページをバックグラウンドで開いている間、実行が完了したときや対応が必要なときに通知を受け取れます。通知はこのブラウザが表示し、外部のサービスには何も送信されません。",
    notificationsBlocked:
      "このページの通知はブロックされています。先にブラウザのサイト設定で許可してください。",
    notificationsInsecure:
      "ブラウザが通知を表示するのは、HTTPS で読み込まれたページだけです。このページは暗号化されていない HTTP で読み込まれています。通知を使うには、`tailscale serve` などの HTTPS プロキシを経由してアプリを開いてください。",
    notificationsUnsupported: "このブラウザは、ページからの通知に対応していません。",
    turnNotificationsOff: "通知をオフにする",
    turnNotificationsOn: "通知をオンにする",
    signOut: "サインアウト",
    signOutNote:
      "このデバイスのペアリングを解除します。もう一度使うには、コンピューターで新しいペアリングリンクを表示して、このデバイスで開いてください。",
    signOutDevice: "このデバイスをサインアウト",
    remoteAccessOn: "リモートアクセス: オン",
    remoteAccessDevices_one: "リモートアクセス · {count} 台",
    remoteAccessDevices_other: "リモートアクセス · {count} 台",
    listeningOn:
      "リモートアクセスは {address}:{port} で待ち受けています。\n設定 → リモートアクセス",
    unreachable:
      "コンピューターに接続できません。コンピューターで Flixa App が起動している必要があります。",
    notRemote: "この操作はリモートデバイスからは利用できません。",
    answeredWithError: "コンピューターからエラーが返されました ({status})。",
    didNotCopy: "このブラウザではコピーできませんでした。",
    onlyHttps: "開けるのは https のリンクだけです。",
    notifyApproval: "承認が必要です: {note}",
    agentHasQuestion: "エージェントから質問があります",
    notifyFinished: "実行が完了しました。",
    notifyFailed: "実行に失敗しました。",
  },
});
