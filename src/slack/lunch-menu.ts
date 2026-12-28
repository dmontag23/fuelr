import type {
	ActionsBlock,
	AlertBlock,
	Button,
	HeaderBlock,
	LayoutBlock,
	ModalView,
	SectionBlock,
	StaticSelect,
} from "@slack/types";
import { z } from "zod";
import {
	type LunchMenu,
	type MenuCategory,
	type MenuChoice,
	type MenuItem,
	type MenuRequest,
	menuCategories,
	type VendorMenu,
} from "#src/lunch/menu.ts";
import {
	type FeedrProfile,
	foodConflicts,
	menuItemConflicts,
	missingProfileSettings,
} from "#src/lunch/restrictions.ts";
import {
	foodLabelName,
	menuExclusion,
	menuItemExclusionReason,
	profileSettingNames,
} from "./food-labels.ts";
import {
	boldText,
	formatDeliveryDate,
	formatDeliveryWindow,
	formatPrice,
	plainTextSections,
	planContext,
	richTextBlock,
} from "./format.ts";

export const fullMenuAction = "full_menu";
export const menuDialogId = "lunch_menu";
export const menuNavigation = z.object({
	vendorIndex: z.int().nonnegative(),
	category: z.enum(menuCategories),
	page: z.int().nonnegative(),
	itemIndex: z.int().nonnegative().optional(),
});
type MenuLocation = z.infer<typeof menuNavigation>;
const categoryLabels = {
	main: "Mains",
	side: "Sides",
	drink: "Drinks",
} satisfies Record<MenuCategory, string>;
const itemsPerPage = 10;

function profileNotice(profile: FeedrProfile) {
	const missing = missingProfileSettings(profile);
	return missing
		? [
				planContext(
					`fuelr couldn’t check ${profileSettingNames[missing]} on Feedr. Reopen Full menu to try again.`,
				),
			]
		: [];
}

function menuButton(
	actionId: string,
	label: string,
	value: MenuLocation | MenuRequest,
) {
	return {
		type: "button",
		action_id: actionId,
		text: { type: "plain_text", text: label },
		value: JSON.stringify(value),
	} satisfies Button;
}

export function fullMenuButton(
	officeId: string,
	feedrMenuDate: Temporal.Instant,
): ActionsBlock {
	return {
		type: "actions",
		elements: [
			menuButton(fullMenuAction, "Full menu", {
				officeId,
				feedrMenuDate: feedrMenuDate.toString({ fractionalSecondDigits: 3 }),
			}),
		],
	};
}

export function menuMessage(message: string): ModalView {
	return {
		type: "modal",
		title: { type: "plain_text", text: "Full menu" },
		close: { type: "plain_text", text: "Back to lunch" },
		blocks: [planContext(message)],
	};
}

function vendorLabel(vendor: VendorMenu, limit = Infinity) {
	const delivery = formatDeliveryWindow(
		vendor.deliveryStart,
		vendor.deliveryEnd,
	);
	const maxName = limit - delivery.length - 3;
	const name =
		vendor.vendorName.length > maxName
			? `${vendor.vendorName.slice(0, maxName - 1)}…`
			: vendor.vendorName;
	return `${name} · ${delivery}`;
}

function vendorPicker(
	vendors: readonly VendorMenu[],
	location: MenuLocation,
): StaticSelect {
	const options = vendors.map((vendor, vendorIndex) => ({
		text: {
			type: "plain_text" as const,
			text: vendorLabel(vendor, 75),
		},
		value: JSON.stringify({
			vendorIndex,
			category: location.category,
			page: 0,
		} satisfies MenuLocation),
	}));
	const picker = {
		type: "static_select",
		action_id: "menu_vendor",
		placeholder: { type: "plain_text", text: "Choose a vendor" },
		initial_option: options[location.vendorIndex],
	} satisfies StaticSelect;
	if (options.length <= 100) return { ...picker, options };
	// Slack limits each group of vendors to 100 choices.
	const vendorGroups = [];
	for (let start = 0; start < options.length; start += 100) {
		const choices = options.slice(start, start + 100);
		vendorGroups.push({
			label: {
				type: "plain_text" as const,
				text: `Vendors ${start + 1}–${start + choices.length}`,
			},
			options: choices,
		});
	}
	return { ...picker, option_groups: vendorGroups };
}

function categoryPicker(
	vendor: VendorMenu,
	categories: readonly MenuCategory[],
	{ vendorIndex, category: activeCategory }: MenuLocation,
): LayoutBlock {
	const buttons = categories.map((category) => {
		const label = `${categoryLabels[category]} (${vendor.items[category].length})`;
		const selected = category === activeCategory;
		return {
			...menuButton(`menu_${category}`, label, {
				vendorIndex,
				category,
				page: 0,
			}),
			style: selected ? "primary" : undefined,
			accessibility_label: selected ? `${label}, selected` : undefined,
		} satisfies Button;
	});
	const options = buttons.map(({ text, value }) => ({ text, value }));
	return {
		type: "layout",
		label: "Menu categories",
		rows: [
			{
				items: [
					{
						// Centered buttons shift sideways when Slack adds its loading spinner.
						horizontal_alignment: "start",
						block: { type: "actions", elements: buttons },
					},
				],
			},
		],
		// Slack only allows a limited set of fallback blocks. A section with
		// a dropdown lets older clients switch categories too.
		fallback: [
			{
				type: "section",
				text: { type: "plain_text", text: "Category" },
				accessory: {
					type: "static_select",
					action_id: "menu_category",
					options,
					initial_option: options[categories.indexOf(activeCategory)],
				},
			},
		],
	};
}

function itemPrice(item: MenuItem) {
	return item.pricePence === undefined
		? "Price unknown"
		: formatPrice(item.pricePence);
}

const stockLabel = {
	"sold-out": "Sold out",
	"in-stock": "In stock",
	unknown: "Stock unknown",
} satisfies Record<MenuItem["stock"], string>;

function categoryExclusionNotice(
	category: MenuCategory,
	exclusionReasons: readonly (string | undefined)[],
): AlertBlock | undefined {
	const [sharedReason] = exclusionReasons;
	if (
		!sharedReason ||
		exclusionReasons.length < 2 ||
		!exclusionReasons.every((reason) => reason === sharedReason)
	)
		return;
	const categoryName = categoryLabels[category].toLowerCase();
	const text = `All ${exclusionReasons.length} ${categoryName} excluded from draft orders\n${sharedReason}`;
	// Slack limits alerts to 200 characters. Keep longer explanations on the dishes.
	if (text.length <= 200)
		return { type: "alert", level: "info", text: { type: "plain_text", text } };
}

export function fullMenuView(
	menu: LunchMenu,
	selection: MenuLocation = { vendorIndex: 0, category: "main", page: 0 },
): ModalView {
	const { vendorIndex, page } = selection;
	const vendor = menu.vendors[vendorIndex];
	if (!vendor)
		return menuMessage("Feedr has no menu for this lunch right now.");
	const view: ModalView = {
		type: "modal",
		title: {
			type: "plain_text",
			text: `Full menu · ${formatDeliveryDate(menu.date)}`,
		},
		close: { type: "plain_text", text: "Back to lunch" },
		callback_id: menuDialogId,
		notify_on_close: true,
		blocks: [],
	};
	const categories = menuCategories.filter(
		(category) => vendor.items[category].length,
	);
	const category = categories.includes(selection.category)
		? selection.category
		: categories[0];
	const location = { vendorIndex, category: category ?? "main", page };
	if (menu.vendors.length > 1) {
		view.blocks.push({
			type: "actions",
			elements: [vendorPicker(menu.vendors, location)],
		});
	} else {
		view.blocks.push(planContext(vendorLabel(vendor)));
	}
	if (!category) {
		view.blocks.push(planContext("This vendor has no items on the menu yet."));
		return view;
	}
	const items = vendor.items[category];
	view.blocks.push(
		categories.length > 1
			? categoryPicker(vendor, categories, location)
			: planContext(`${categoryLabels[category]} (${items.length})`),
	);
	const start = page * itemsPerPage;
	const end = Math.min(start + itemsPerPage, items.length);
	if (start >= items.length)
		return menuMessage(
			"This page is no longer available. Go back and open Full menu again.",
		);
	view.blocks.push(...profileNotice(menu.profile));
	const exclusionReasons = items.map((item) =>
		menuItemExclusionReason(menuItemConflicts(item, menu.profile)),
	);
	const sharedExclusion = categoryExclusionNotice(category, exclusionReasons);
	view.blocks.push(sharedExclusion ?? { type: "divider" });
	for (const [index, item] of items.slice(start, end).entries()) {
		const summary = [item.name, itemPrice(item)];
		if (item.stock !== "in-stock") summary.push(stockLabel[item.stock]);
		const exclusion = exclusionReasons[start + index];
		const itemSummary = summary.join(" · ");
		view.blocks.push({
			type: "section",
			text: {
				type: "plain_text",
				text:
					exclusion && !sharedExclusion
						? `${itemSummary}\n🚫 Excluded from draft orders · ${exclusion}`
						: itemSummary,
			},
			accessory: {
				...menuButton("menu_item", "Details", {
					...location,
					itemIndex: start + index,
				}),
				accessibility_label: `Details for ${item.name}`.slice(0, 75),
			},
		} satisfies SectionBlock);
	}
	const pageButtons: Button[] = [];
	if (page > 0)
		pageButtons.push(
			menuButton("menu_previous_page", "← Previous page", {
				...location,
				page: page - 1,
			}),
		);
	if (end < items.length)
		pageButtons.push(
			menuButton("menu_next_page", "Next page →", {
				...location,
				page: page + 1,
			}),
		);
	if (pageButtons.length) {
		const range = start + 1 === end ? String(end) : `${start + 1}–${end}`;
		const pageLabel = `${categoryLabels[category]} · ${range} of ${items.length}`;
		view.blocks.push(
			{ type: "divider" },
			planContext(
				sharedExclusion
					? `${pageLabel} · All excluded from draft orders`
					: pageLabel,
			),
			{ type: "actions", elements: pageButtons },
		);
	}
	return view;
}

function foodLabels({ allergens, dietaries }: MenuChoice) {
	const allergenList = allergens?.length
		? allergens.map(foodLabelName).join(", ")
		: allergens
			? "None declared"
			: "Unknown";
	const labels = [`Allergens · ${allergenList}`];
	if (dietaries?.length)
		labels.push(`Dietary labels · ${dietaries.map(foodLabelName).join(", ")}`);
	if (!dietaries) labels.push("Dietary labels unknown");
	return labels.join("\n");
}

function choiceCost({ pricePence }: MenuChoice) {
	if (pricePence === undefined) return "Price unknown";
	return pricePence === 0 ? "Included" : `+${formatPrice(pricePence)}`;
}

function choiceDetails(choices: readonly MenuChoice[], profile: FeedrProfile) {
	if (!choices.length) return planContext("No choices listed.");
	return richTextBlock(
		choices.flatMap((choice, index) => {
			const exclusion = menuExclusion(foodConflicts(choice, profile));
			return [
				boldText(`${index ? "\n\n" : ""}${choice.name}`),
				{
					type: "text",
					text: [
						` · ${choiceCost(choice)}`,
						choice.stock === "in-stock" ? undefined : stockLabel[choice.stock],
						exclusion,
						foodLabels(choice),
					]
						.filter(Boolean)
						.join("\n"),
				},
			];
		}),
	);
}

function choiceRule(minimum: number, maximum?: number) {
	if (!minimum)
		return maximum === undefined ? "Optional" : `Optional · Up to ${maximum}`;
	if (minimum === maximum) return `Choose ${minimum}`;
	return maximum === undefined
		? `Choose at least ${minimum}`
		: `Choose ${minimum}–${maximum}`;
}

function menuHeading(text: string): (HeaderBlock | SectionBlock)[] {
	if (text.length > 150) return plainTextSections(text);
	return [{ type: "header", text: { type: "plain_text", text } }];
}

export function menuItemView(
	menu: LunchMenu,
	{ vendorIndex, category, itemIndex }: MenuLocation,
): ModalView {
	const vendor = menu.vendors[vendorIndex];
	const item =
		itemIndex === undefined ? undefined : vendor?.items[category][itemIndex];
	if (!item || !vendor)
		return menuMessage(
			"This item is no longer available. Go back to the menu.",
		);
	const view: ModalView = {
		type: "modal",
		title: { type: "plain_text", text: "Item details" },
		close: { type: "plain_text", text: "Back to menu" },
		blocks: [
			planContext(`${formatDeliveryDate(menu.date)} · ${vendorLabel(vendor)}`),
		],
	};
	const summary = [item.name, itemPrice(item), stockLabel[item.stock]];
	if (item.orderLimit) summary.push(`Limit ${item.orderLimit}`);
	view.blocks.push(...menuHeading(summary.join(" · ")));
	view.blocks.push(...profileNotice(menu.profile));
	const exclusion = menuExclusion(menuItemConflicts(item, menu.profile));
	if (exclusion) view.blocks.push(...plainTextSections(exclusion));
	if (item.description)
		view.blocks.push(...plainTextSections(item.description));
	view.blocks.push(...plainTextSections(foodLabels(item)));
	for (const group of item.options ?? []) {
		view.blocks.push(
			{ type: "divider" },
			...menuHeading(
				`${group.name} · ${choiceRule(group.minimum, group.maximum)}`,
			),
			choiceDetails(group.choices, menu.profile),
		);
	}
	view.blocks.push(
		{ type: "divider" },
		...menuHeading("Ingredients"),
		...plainTextSections(item.ingredients ?? "Not provided by the vendor."),
	);
	return view;
}
