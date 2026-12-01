import type SteamCommunity from 'steamcommunity';

// Подарочные обмены (SDA-48): входящие предложения, где с нашей стороны предметов нет, а нам
// предметы дают. Их принятие не требует мобильного подтверждения и ничего у аккаунта не забирает.
// Всё остальное (мы что-то отдаём, пустое предложение, непонятный ответ Steam) не трогаем.

const REQUEST_TIMEOUT = 30000;
const OFFER_STATE_ACTIVE = 2;
// accountid (младшие 32 бита) -> SteamID64 обычного аккаунта
const STEAM_ID64_BASE = BigInt('76561197960265728');
// Объект, а не константа: тесты подменяют паузу. 3 с между принятиями, как у SIH.
export const GIFT_OFFER_TIMING = { betweenAcceptsMs: 3000, escrowCacheMs: 60 * 60_000 };

export interface GiftOffer {
    id: string;
    /** SteamID64 отправителя: его требует форма принятия */
    partner: string;
    items: number;
}
/** Чьи подарки принимать и принимать ли те, что уйдут на удержание (SDA-48). */
export interface GiftPolicy {
    allowSender(partner: string): boolean;
    skipEscrow: boolean;
}
export const ACCEPT_ANY_GIFT: GiftPolicy = { allowSender: () => true, skipEscrow: false };

export interface GiftOfferResult {
    id: string;
    partner: string;
    items: number;
    ok: boolean;
    /** Не принимали и не пытались: отправитель не из списка или обмен уйдёт на удержание */
    skipped?: 'sender' | 'escrow';
    /** Причина отказа без текста библиотек: в нём бывает адрес запроса с токеном */
    reason?: string;
}

/**
 * Ошибка запроса без секретов: адрес GetTradeOffers несёт access_token, а HTTP-библиотека может
 * процитировать адрес в тексте своей ошибки. Наружу идёт только код или текст самого Steam.
 */
export class GiftOfferError extends Error {
    constructor(readonly reason: string) {
        super(`Gift offers: ${reason}`);
        this.name = 'GiftOfferError';
    }
}

const isItemList = (value: unknown): value is unknown[] => Array.isArray(value);

/**
 * Подарки из ответа IEconService/GetTradeOffers. Steam не присылает items_to_give, когда мы ничего
 * не отдаём; любое другое значение, кроме пустого массива, считается «отдаём» — такое не принимаем.
 */
export function parseGiftOffers(body: unknown): GiftOffer[] {
    const received = (body as { response?: { trade_offers_received?: unknown } } | null)?.response?.trade_offers_received;
    if (!isItemList(received)) return [];
    const gifts: GiftOffer[] = [];
    for (const entry of received) {
        if (!entry || typeof entry !== 'object') continue;
        const offer = entry as Record<string, unknown>;
        if (typeof offer.tradeofferid !== 'string' || !/^\d{1,20}$/.test(offer.tradeofferid)) continue;
        if (offer.trade_offer_state !== OFFER_STATE_ACTIVE) continue;
        if (offer.is_our_offer !== false) continue;
        const giving = offer.items_to_give;
        if (giving !== undefined && !(isItemList(giving) && giving.length === 0)) continue;
        if (!isItemList(offer.items_to_receive) || offer.items_to_receive.length === 0) continue;
        const accountId = offer.accountid_other;
        if (typeof accountId !== 'number' || !Number.isSafeInteger(accountId) || accountId <= 0 || accountId > 0xffffffff) continue;
        gifts.push({
            id: offer.tradeofferid,
            partner: (STEAM_ID64_BASE + BigInt(accountId)).toString(),
            items: offer.items_to_receive.length,
        });
    }
    return gifts;
}

/** Токен веб-сессии из cookie steamLoginSecure («steamid||jwt»): им подписывается запрос к Web API. */
export function webAccessToken(community: SteamCommunity): string | null {
    const jar = (community as unknown as { _jar?: { getCookieString(url: string): string } })._jar;
    const cookies = jar ? jar.getCookieString('https://steamcommunity.com') : '';
    const match = /(?:^|;\s*)steamLoginSecure=([^;]+)/.exec(cookies);
    if (!match) return null;
    try {
        return decodeURIComponent(match[1]).split('||')[1] || null;
    } catch {
        return null;
    }
}

function failureReason(err: unknown, response?: { statusCode?: number }): string {
    const status = response?.statusCode;
    if (typeof status === 'number' && status >= 300) return `HTTP ${status}`;
    const code = (err as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,40}$/.test(code)) return code;
    if (typeof code === 'number' && code >= 100 && code <= 599) return `HTTP ${code}`;
    const message = (err as { message?: unknown } | null)?.message;
    if (message === 'Not Logged In' || message === 'Family View Restricted' || message === 'Malformed JSON response') return message;
    return 'request failed';
}

/** Запрос клиентом аккаунта: его прокси, заголовки и отказ, если клиент уже заменён. */
function communityRequest(community: SteamCommunity, options: Record<string, unknown>, json = true): Promise<{ status: number, body: any }> {
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (run: () => void) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            run();
        };
        // У httpRequest нет отмены: поздний ответ уже ничего не меняет
        const timer = setTimeout(() => finish(() => reject(new GiftOfferError('timed out'))), REQUEST_TIMEOUT + 1000);
        const callback = (err: unknown, response?: { statusCode?: number }, body?: any) => {
            finish(() => {
                // Ответ с ошибкой и телом (Steam объясняет отказ в strError) разбирает вызывающий
                if (err && !(response?.statusCode && body && typeof body === 'object')) {
                    const code = (err as { code?: unknown } | null)?.code;
                    // Наши собственные ошибки (прокси, смена маршрута) идут как есть
                    if (code === 'PROXY_UNAVAILABLE' || code === 'STALE_OPERATION') return reject(err);
                    return reject(new GiftOfferError(failureReason(err, response)));
                }
                resolve({ status: response?.statusCode || 0, body });
            });
        };
        try {
            // В установленных типах нет варианта (options, callback, source)
            const httpRequest = community.httpRequest as unknown as (options: object, completion: typeof callback, source: string) => void;
            httpRequest.call(community, { ...options, json, timeout: REQUEST_TIMEOUT }, callback, 'steamcommunity');
        } catch (err) {
            finish(() => reject(err));
        }
    });
}

export async function fetchGiftOffers(community: SteamCommunity): Promise<GiftOffer[]> {
    const token = webAccessToken(community);
    if (!token) throw new GiftOfferError('Not Logged In');
    const { status, body } = await communityRequest(community, {
        uri: 'https://api.steampowered.com/IEconService/GetTradeOffers/v1/',
        method: 'GET',
        qs: {
            access_token: token,
            get_received_offers: 1,
            active_only: 1,
            // С active_only Steam добавляет предложения, изменившиеся после этой отметки: в будущем их нет
            time_historical_cutoff: Math.floor(Date.now() / 1000) + 365 * 24 * 3600,
        },
    });
    if (status !== 200 || !body || typeof body.response !== 'object' || body.response === null) {
        throw new GiftOfferError(status === 200 ? 'unexpected response' : `HTTP ${status}`);
    }
    return parseGiftOffers(body);
}

/** Текст отказа от самого Steam, обрезанный: «... (15)» и подобное. */
const steamRefusal = (body: any): string | null =>
    typeof body?.strError === 'string' && body.strError.trim() ? body.strError.trim().slice(0, 200) : null;

// Обмены, которые уйдут на удержание: страницу такого обмена не перечитываем каждый проход
const heldOffers = new Map<string, number>();

/**
 * Сколько дней Steam продержит полученные предметы (у отправителя нет мобильного аутентификатора
 * или он подключён недавно). Берётся со страницы обмена; null — узнать не удалось.
 */
export async function giftEscrowDays(community: SteamCommunity, offer: GiftOffer): Promise<number | null> {
    try {
        const { status, body } = await communityRequest(community, {
            uri: `https://steamcommunity.com/tradeoffer/${offer.id}/`,
            method: 'GET',
        }, false);
        const match = status === 200 && typeof body === 'string' ? /\bg_daysTheirEscrow\s*=\s*(\d{1,3})\s*;/.exec(body) : null;
        return match ? Number(match[1]) : null;
    } catch (err) {
        const code = (err as { code?: unknown } | null)?.code;
        if (code === 'PROXY_UNAVAILABLE' || code === 'STALE_OPERATION') throw err;
        return null;
    }
}

export async function acceptGiftOffer(community: SteamCommunity, offer: GiftOffer): Promise<GiftOfferResult> {
    const result = (rest: { ok: boolean, reason?: string }): GiftOfferResult => ({ id: offer.id, partner: offer.partner, items: offer.items, ...rest });
    try {
        const { status, body } = await communityRequest(community, {
            uri: `https://steamcommunity.com/tradeoffer/${offer.id}/accept`,
            method: 'POST',
            headers: { Referer: `https://steamcommunity.com/tradeoffer/${offer.id}/` },
            form: {
                sessionid: community.getSessionID(),
                serverid: 1,
                tradeofferid: offer.id,
                partner: offer.partner,
                captcha: '',
            },
        });
        const refusal = steamRefusal(body);
        if (status !== 200 || refusal) return result({ ok: false, reason: refusal || `HTTP ${status}` });
        // Подарку подтверждение не нужно; если Steam его всё же просит, принятым не считаем
        if (!body || !body.tradeid || body.needs_mobile_confirmation || body.needs_email_confirmation) {
            return result({ ok: false, reason: 'not completed' });
        }
        return result({ ok: true });
    } catch (err) {
        const code = (err as { code?: unknown } | null)?.code;
        if (code === 'PROXY_UNAVAILABLE' || code === 'STALE_OPERATION') throw err;
        return result({ ok: false, reason: err instanceof GiftOfferError ? err.reason : failureReason(err) });
    }
}

/**
 * Один проход по аккаунту: список входящих и принятие подарков по одному.
 * beforeRequest бросает, если клиент аккаунта больше не годится (сменился прокси, архив).
 * Подарок не от разрешённого отправителя и подарок, который уйдёт на удержание (если так
 * настроено), остаются как есть; неизвестное удержание считается удержанием.
 */
export async function acceptGiftOffers(community: SteamCommunity, beforeRequest: () => void, policy: GiftPolicy = ACCEPT_ANY_GIFT): Promise<GiftOfferResult[]> {
    beforeRequest();
    const offers = await fetchGiftOffers(community);
    const results: GiftOfferResult[] = [];
    let sent = 0;
    const pause = async () => {
        if (sent++) await new Promise(resolve => setTimeout(resolve, GIFT_OFFER_TIMING.betweenAcceptsMs));
        beforeRequest();
    };
    const now = Date.now();
    for (const [id, until] of heldOffers) if (until <= now) heldOffers.delete(id);
    for (const offer of offers) {
        const skip = (skipped: 'sender' | 'escrow') => results.push({ id: offer.id, partner: offer.partner, items: offer.items, ok: false, skipped });
        if (!policy.allowSender(offer.partner)) { skip('sender'); continue; }
        if (policy.skipEscrow) {
            if (heldOffers.has(offer.id)) { skip('escrow'); continue; }
            await pause();
            if ((await giftEscrowDays(community, offer)) !== 0) {
                if (heldOffers.size < 2000) heldOffers.set(offer.id, Date.now() + GIFT_OFFER_TIMING.escrowCacheMs);
                skip('escrow');
                continue;
            }
        }
        await pause();
        results.push(await acceptGiftOffer(community, offer));
    }
    return results;
}

/** Для тестов: забыть, какие обмены уходили на удержание. */
export const forgetHeldGiftOffers = () => heldOffers.clear();
