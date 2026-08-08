// Static-but-plausible seller data for the lunch scenario (PRD §2, §8.1).
// The data isn't the point — the payment is. MCC 5812 = eating places.

export interface MenuItem {
  name: string;
  priceCents: number;
  dietary: ("vegan" | "vegetarian" | "dairy-free" | "contains-dairy" | "gluten-free")[];
}

export interface Venue {
  id: string;
  name: string;
  mcc: number;
  items: MenuItem[];
}

export const VENUES: Venue[] = [
  {
    id: "sunrise-deli",
    name: "Sunrise Deli",
    mcc: 5812,
    items: [
      { name: "Vegan Buddha Bowl", priceCents: 1240, dietary: ["vegan", "dairy-free", "gluten-free"] },
      { name: "Grilled Chicken Wrap", priceCents: 1150, dietary: ["dairy-free"] },
      { name: "Turkey Club", priceCents: 1195, dietary: ["contains-dairy"] },
      { name: "Caprese Panini", priceCents: 1095, dietary: ["vegetarian", "contains-dairy"] },
    ],
  },
  {
    id: "green-leaf-kitchen",
    name: "Green Leaf Kitchen",
    mcc: 5812,
    items: [
      { name: "Miso Soba Bowl", priceCents: 1290, dietary: ["vegan", "dairy-free"] },
      { name: "Falafel Plate", priceCents: 1150, dietary: ["vegetarian", "dairy-free"] },
      { name: "Chicken Caesar Salad", priceCents: 1275, dietary: ["contains-dairy"] },
    ],
  },
];

export function findItem(venueId: string, itemName: string): { venue: Venue; item: MenuItem } | null {
  const venue = VENUES.find((v) => v.id === venueId);
  const item = venue?.items.find((i) => i.name === itemName);
  if (!venue || !item) return null;
  return { venue, item };
}
