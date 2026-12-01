enum GiftOffersChannels {
    /** Request the gift offers settings and log; the reply comes on the same channel as GiftOffersView. Main also sends it after each accepted gift. */
    'GIFT_OFFERS_GET' = 'GIFT_OFFERS_GET',
    /** Save changed settings, GiftOffersPatch. Reply: GIFT_OFFERS_GET with the full state (and GIFT_OFFERS_ERROR when rejected). */
    'GIFT_OFFERS_SAVE' = 'GIFT_OFFERS_SAVE',
    /** Save rejected; the text is translated in main. */
    'GIFT_OFFERS_ERROR' = 'GIFT_OFFERS_ERROR'
}

export default GiftOffersChannels;
