// SDA-29: ссылка на расширение в Chrome Web Store — проверка только ради подсказки под полем.
// Решает main (electron/components/Browser/webStoreExtension.ts, parseWebStoreLink): он заново
// разбирает ссылку, сам качает CRX и проверяет подпись.

export type WebStoreLinkError = "empty" | "invalid";

const EXTENSION_ID = /^[a-p]{32}$/;
const STORE_LINK = /^https?:\/\/(chromewebstore\.google\.com\/detail|chrome\.google\.com\/webstore\/detail)\/(?:[^/?#]+\/)?[a-p]{32}(?:[/?#].*)?$/;

export function webStoreLinkError(value: string): WebStoreLinkError | null {
    if (!value) return "empty";
    if (EXTENSION_ID.test(value) || STORE_LINK.test(value)) return null;
    return "invalid";
}
