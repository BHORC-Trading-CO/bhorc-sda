import { onTrusted } from '../trustedIpc';
import GiftOffersChannels from '../../../interfaces/IpcChannels/GiftOffersChannels';
import { giftOffersGetListener, giftOffersSaveListener } from '../../GiftOffers/Listeners/giftOffersListeners';

export default () => {
    onTrusted(GiftOffersChannels.GIFT_OFFERS_GET, giftOffersGetListener);
    onTrusted(GiftOffersChannels.GIFT_OFFERS_SAVE, giftOffersSaveListener);
}
