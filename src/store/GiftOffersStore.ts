import { makeAutoObservable } from "mobx";
import { Store } from "./store";
import { GiftLogEntry, GiftOffersPatch, GiftOffersSettings, GiftOffersView } from "../../electron/interfaces/GiftOffers/GiftOffersInterface";

// Store of the gift trade offers card on the Settings page (SDA-48): whose gifts are accepted, for
// which accounts, how often, and the log of accepted gifts. Only the changed fields are sent; main
// validates them, merges and replies with the full state, which replaces ours. Main also sends the
// state after every accepted gift, so the log fills in while the page is open.
class GiftOffersStore {
    root: Store;
    isLoaded: boolean;
    settings: GiftOffersSettings;
    log: GiftLogEntry[];
    /** Last refusal from main, already translated. */
    error: string | null;

    constructor(root: Store) {
        this.root = root;
        this.isLoaded = false;
        this.settings = { senders: "anyone", allowedSenders: [], skipEscrow: false, intervalMinutes: 3, scope: "all", groupIds: [] };
        this.log = [];
        this.error = null;

        makeAutoObservable(this, { root: false });

        window.Main.giftOffers.onGet((event, view) => this.apply(view));
        window.Main.giftOffers.onError((event, error) => this.setError(error.message));
        this.load();
    }

    load() {
        this.error = null;
        window.Main.giftOffers.get();
    }

    apply(view: GiftOffersView) {
        this.settings = view.settings;
        this.log = view.log;
        this.isLoaded = true;
    }

    setError(message: string | null) {
        this.error = message;
    }

    save(patch: GiftOffersPatch) {
        this.error = null;
        // Shown at once; main's reply confirms it or brings the saved value back.
        this.settings = { ...this.settings, ...patch };
        window.Main.giftOffers.save(patch);
    }
}

export default GiftOffersStore;
