/**
 * Deterministic delivery-ETA model.
 *
 *   eta = prep_minutes + travel_minutes
 *   travel_minutes = ceil(haversine_km * ROAD_FACTOR / SPEED_KMH * 60) + HANDOVER_MIN
 *
 * Straight-line (haversine) distance underestimates real roads, so we multiply
 * by a road factor. 20 km/h is a typical Indian city delivery speed. Same
 * inputs always give the same ETA, which keeps the evals reproducible.
 */
export const ROAD_FACTOR = 1.3;
export const SPEED_KMH = 20;
export const HANDOVER_MIN = 5;

/** City centres, used when a user has no delivery coordinates. */
export const CITY_CENTRES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

const CITY_ALIASES: Record<string, string> = {
  bengaluru: "Bengaluru",
  bangalore: "Bengaluru",
  blr: "Bengaluru",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  ncr: "Delhi",
  hyderabad: "Hyderabad",
  chennai: "Chennai",
  madras: "Chennai",
  pune: "Pune",
  poona: "Pune",
};

/** "Bangalore" -> "Bengaluru". Unknown cities are returned trimmed, unchanged. */
export function normaliseCity(city: string): string {
  const key = city.trim().toLowerCase();
  return CITY_ALIASES[key] ?? city.trim();
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function travelMinutes(km: number): number {
  return Math.ceil(((km * ROAD_FACTOR) / SPEED_KMH) * 60) + HANDOVER_MIN;
}

export function etaMinutes(prepMinutes: number, from: { lat: number; lng: number }, to: { lat: number; lng: number }) {
  const km = haversineKm(from, to);
  return { distanceKm: Math.round(km * 10) / 10, travelMinutes: travelMinutes(km), etaMinutes: prepMinutes + travelMinutes(km) };
}

/** Where we deliver to: the user's saved coordinates, else their city centre. */
export function deliveryPoint(user: { lat: number | null; lng: number | null; city: string }) {
  if (user.lat != null && user.lng != null) return { lat: user.lat, lng: user.lng };
  return CITY_CENTRES[normaliseCity(user.city)] ?? null;
}

/** Delivery fee grows with distance: ₹25 base + ₹8/km beyond 3 km, rounded. */
export function deliveryFee(km: number): number {
  return 25 + Math.max(0, Math.round((km - 3) * 8));
}

/**
 * Is a restaurant open right now? `is_open=false` in the dataset means closed
 * regardless of hours. Hours like "18:00-02:00" wrap past midnight. Times are
 * evaluated in IST, because all six cities are in India.
 */
export function isOpenAt(r: { isOpen: boolean; openHours: string }, now = new Date()): boolean {
  if (!r.isOpen) return false;
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(r.openHours);
  if (!m) return false; // unknown format: be conservative
  const [, oh, om, ch, cm] = m.map(Number) as [number, number, number, number, number];
  const open = oh * 60 + om;
  const close = ch * 60 + cm;
  const ist = new Date(now.getTime() + 330 * 60_000);
  const t = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return open <= close ? t >= open && t < close : t >= open || t < close;
}
