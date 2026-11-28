export interface TradeUrl {
  partner: string;
  token: string;
  steamId64: string;
}

export function parseTradeUrl(input: string): TradeUrl | null {
  if (!/^https:\/\/steamcommunity\.com\/tradeoffer\/new\/\?[^#\s]+$/.test(input)) return null;
  const params = new URL(input).searchParams;
  const partner = params.get("partner");
  const token = params.get("token");
  if (params.size !== 2 || !partner || !token || !/^[0-9]{1,10}$/.test(partner) || !/^[A-Za-z0-9_-]+$/.test(token)) return null;

  const accountId = BigInt(partner);
  if (accountId === 0n || accountId > 0xffff_ffffn) return null;

  return { partner, token, steamId64: (76561197960265728n + accountId).toString() };
}
