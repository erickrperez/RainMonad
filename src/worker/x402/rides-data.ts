// Second x402-priced data catalog, alongside venues-data.ts — proves the
// stablecoin/HTTP rail isn't hardcoded to one category. Same pattern: a
// small, fixed, plausible dataset behind a paid GET. MCC 4121 = taxicabs
// and limousines.

export interface RideOption {
  provider: string;
  mcc: number;
  fareToAirportCents: number;
  etaMinutes: number;
  notes: string;
}

export const RIDES: RideOption[] = [
  {
    provider: "Airport Shuttle Co",
    mcc: 4121,
    fareToAirportCents: 2200,
    etaMinutes: 35,
    notes: "Shared shuttle, scheduled pickup",
  },
  {
    provider: "City Taxi Co",
    mcc: 4121,
    fareToAirportCents: 3500,
    etaMinutes: 20,
    notes: "Standard metered taxi, on-demand",
  },
  {
    provider: "Premium Car Service",
    mcc: 4121,
    fareToAirportCents: 6500,
    etaMinutes: 18,
    notes: "Private sedan, meet-and-greet",
  },
];
