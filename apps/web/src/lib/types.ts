export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

export interface Profile {
  id: string;
  email: string;
  name: string;
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number;
  address: string | null;
  lat: number | null;
  lng: number | null;
}

export interface CartItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
  safe_for_you: boolean;
  blocked_reasons: string[];
}

export interface Cart {
  restaurant: { id: string; name: string; city: string; accepting_orders: boolean } | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number | null;
  distance_km: number | null;
  warnings: string[];
}

export type OrderStatus = "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";

export interface Order {
  order_id: string;
  restaurant: { id: string; name: string };
  items: { dish_id: string; name: string; quantity: number; unit_price: number }[];
  total: number;
  delivery_address: string;
  placed_at: string;
  eta_minutes: number;
  cancellable: boolean;
  status: OrderStatus;
  timeline: { status: OrderStatus; at: string }[];
  next_status: OrderStatus | null;
  next_status_at: string | null;
  delivered_by: string | null;
}

export const DIETS: { value: Diet; label: string; hint: string }[] = [
  { value: "veg", label: "Vegetarian", hint: "No meat, fish or egg" },
  { value: "eggetarian", label: "Eggetarian", hint: "Vegetarian plus egg" },
  { value: "jain", label: "Jain", hint: "Vegetarian, no root vegetables" },
  { value: "nonveg", label: "Non-vegetarian", hint: "Everything" },
];

/** The allergens Twiggy's menu data tracks (the API's KNOWN_ALLERGENS). */
export const ALLERGENS: { value: string; label: string }[] = [
  { value: "peanut", label: "Peanuts" },
  { value: "tree_nut", label: "Tree nuts" },
  { value: "dairy", label: "Dairy" },
  { value: "gluten", label: "Gluten" },
  { value: "soy", label: "Soy" },
  { value: "egg", label: "Egg" },
  { value: "shellfish", label: "Shellfish" },
];

export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"] as const;

export const STATUS_LABEL: Record<OrderStatus, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};
export const STATUS_FLOW: OrderStatus[] = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];

export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
