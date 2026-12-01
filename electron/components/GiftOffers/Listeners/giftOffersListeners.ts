import { IpcMainEvent } from "electron";
import GiftOffersChannels from "../../../interfaces/IpcChannels/GiftOffersChannels";
import { parseGiftPatch } from "../giftSettings";
import { getGiftSettings, giftOffersView, saveGiftSettings } from "../../SteamAccount/giftAutoAccept";
import { t } from "../../../i18n";

function replyView(event: IpcMainEvent) {
    event.reply(GiftOffersChannels.GIFT_OFFERS_GET, giftOffersView());
}

function replyError(event: IpcMainEvent, message: string) {
    event.reply(GiftOffersChannels.GIFT_OFFERS_ERROR, { message });
}

export function giftOffersGetListener(event: IpcMainEvent) {
    try {
        replyView(event);
    } catch (err) {
        replyError(event, err instanceof Error ? err.message : String(err));
    }
}

/** Save from the Settings page. On refusal the page gets the reason and the saved state back. */
export function giftOffersSaveListener(event: IpcMainEvent, incoming: unknown) {
    try {
        const patch = parseGiftPatch(incoming);
        if ("rejected" in patch) {
            const key = patch.rejected === "allowedSenders" || patch.rejected === "intervalMinutes" ? patch.rejected : "invalid";
            replyError(event, t(`errors.giftOffers.${key}`));
        } else {
            // The running round reads the settings before each account: the change applies at once
            saveGiftSettings({ ...getGiftSettings(), ...patch });
        }
        replyView(event);
    } catch (err) {
        replyError(event, err instanceof Error ? err.message : String(err));
        try {
            replyView(event);
        } catch {}
    }
}
