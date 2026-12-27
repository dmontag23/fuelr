export interface MenuRequest {
	officeId: string;
	feedrMenuDate: string;
}

export const menuCategories = ["main", "side", "drink"] as const;
export type MenuCategory = (typeof menuCategories)[number];

export interface MenuChoice {
	name: string;
	pricePence?: number;
	allergens?: readonly string[];
	dietaries?: readonly string[];
}

export interface MenuItem extends MenuChoice {
	description?: string;
	ingredients?: string;
	stock: "in-stock" | "sold-out" | "unknown";
	orderLimit?: number;
	options?: readonly {
		name: string;
		minimum: number;
		maximum?: number;
		choices: readonly MenuChoice[];
	}[];
}

export interface VendorMenu {
	vendorName: string;
	deliveryStart: Temporal.PlainTime;
	deliveryEnd?: Temporal.PlainTime;
	items: Record<MenuCategory, MenuItem[]>;
}

export interface LunchMenu {
	date: Temporal.PlainDate;
	vendors: readonly VendorMenu[];
}
